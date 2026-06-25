import base64
import cv2
import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import json
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import os
import time
from collections import deque
import sys
from groq import Groq

if sys.stdout.encoding.lower() != 'utf-8':
    sys.stdout.reconfigure(encoding='utf-8')

# ─── Config ───────────────────────────────────────────────────────────────────

GROQ_API_KEY = os.environ.get("GROQ_API_KEY")
if not GROQ_API_KEY:
    raise RuntimeError("GROQ_API_KEY environment variable is required")
groq_client = Groq(api_key=GROQ_API_KEY)

# Groq has generous rate limits — 3s intervals are fine
ANALYSIS_INTERVAL_SECONDS = 3.0

# Groq vision model — fast, accurate
GROQ_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct"

# Engagement states the model can return
STUDENT_STATES = [
    "engaged",       # Actively coding / following along well
    "confused",      # Furrowed brow, head tilt — probably stuck
    "bored",         # Distracted, looking away, not engaged
    "happy",         # Smiling, enjoying the session
    "frustrated",    # Tense, stressed — maybe hit a blocker
    "neutral",       # No strong signal, listening
    "absent",        # Not visible / looking completely away
]

SYSTEM_PROMPT = """You are an AI assistant embedded in a 1-on-1 online coding tutoring platform. Your job is to analyze a student's webcam frame and help the instructor understand how to respond RIGHT NOW.

The context is a live coding lesson — the student is learning to code via video call with their instructor.

Classify the student into EXACTLY ONE state:
- engaged: actively coding, leaning forward, focused on screen, nodding — they are in flow
- confused: furrowed brows, tilted head, blank stare, squinting — they don't understand something
- bored: slouched, looking away, distracted, glazed eyes — losing interest
- happy: smiling, nodding enthusiastically, excited — positive momentum
- frustrated: tense jaw, heavy sighing expression, stressed — hit a blocker or error
- neutral: calm listening face, no strong signal — processing information
- absent: not visible, camera off, or completely looking away

CRITICAL INSTRUCTION: For "signals", ONLY list visual cues that are STRICTLY VISIBLE in the image. DO NOT hallucinate features (e.g., do not say "hands on face" if hands are not visible in the frame). Describe exactly what their face/eyes/posture are doing in this exact moment.

Respond ONLY with a valid JSON object (no markdown, no explanation):
{
  "state": "<one of the states above>",
  "confidence": <0.0-1.0>,
  "signals": ["<visible cue 1>", "<visible cue 2>"],
  "coaching_action": "<specific thing the instructor should do RIGHT NOW, max 12 words>",
  "session_moment": "<one of: 'good_to_advance' | 'needs_check_in' | 'take_a_break' | 'intervene_now' | 'keep_going'>",
  "suggestion": "<one sentence instructor tip tailored to coding instruction>"
}"""

# ─── Lifespan & App ───────────────────────────────────────────────────────────

executor = ThreadPoolExecutor(max_workers=4)

@asynccontextmanager
async def lifespan(app: FastAPI):
    print("🎓 Student Engagement Analyzer started (powered by Groq)")
    yield
    executor.shutdown(wait=False)
    print("🛑 Server shutting down")

app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ─── State Tracker ────────────────────────────────────────────────────────────

class StudentStateTracker:
    """Tracks engagement history per student for trend analysis."""

    def __init__(self, window=10):
        self.history: deque = deque(maxlen=window)
        self.last_analysis_time: float = 0.0
        self.current_state: dict = {"state": "neutral", "confidence": 0.65}

    def update(self, result: dict):
        self.history.append(result["state"])
        self.current_state = result

    def get_trend(self) -> str:
        """Returns dominant state over the last N readings."""
        if not self.history:
            return "neutral"
        return max(set(self.history), key=self.history.count)

    def should_analyze(self) -> bool:
        return (time.time() - self.last_analysis_time) >= ANALYSIS_INTERVAL_SECONDS

# One tracker per connected WebSocket client
trackers: dict[str, StudentStateTracker] = {}

# ─── Groq Vision Analysis ─────────────────────────────────────────────────────

def preprocess_frame(raw_bytes: bytes, target_width: int = 640) -> tuple[bytes, str]:
    """
    Decode base64 → BGR → resize → re-encode as JPEG.
    Returns (jpeg_bytes, base64_string_with_prefix).
    """
    # Strip data URI prefix if present
    raw_str = raw_bytes.decode() if isinstance(raw_bytes, bytes) else raw_bytes
    if "," in raw_str:
        pure_b64 = raw_str.split(",", 1)[1]
    else:
        pure_b64 = raw_str

    nparr = np.frombuffer(base64.b64decode(pure_b64), np.uint8)
    frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

    if frame is None:
        raise ValueError("Could not decode frame")

    h, w = frame.shape[:2]
    if w > target_width:
        scale = target_width / w
        frame = cv2.resize(frame, (target_width, int(h * scale)))

    # Basic brightness correction for dark webcams
    frame = cv2.convertScaleAbs(frame, alpha=1.1, beta=10)

    _, buffer = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
    jpeg_bytes = bytes(buffer)
    b64_str = base64.b64encode(jpeg_bytes).decode("utf-8")
    return jpeg_bytes, b64_str


def analyze_frame_with_groq(b64_image: str) -> dict:
    """
    Send a base64 JPEG frame to Groq's vision model and get engagement classification.
    Runs in a thread pool to avoid blocking the event loop.
    """
    try:
        response = groq_client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": SYSTEM_PROMPT,
                        },
                        {
                            "type": "image_url",
                            "image_url": {
                                "url": f"data:image/jpeg;base64,{b64_image}",
                            },
                        },
                    ],
                }
            ],
            temperature=0.2,
            max_tokens=350,
        )

        text = response.choices[0].message.content.strip()

        # Strip markdown fences if the model adds them
        if text.startswith("```"):
            parts = text.split("```")
            text = parts[1] if len(parts) > 1 else text
            if text.startswith("json"):
                text = text[4:]

        result = json.loads(text.strip())

        # Validate state
        if result.get("state") not in STUDENT_STATES:
            result["state"] = "neutral"

        # Normalize confidence
        raw_conf = result.get("confidence", 0.0)
        if raw_conf is None or raw_conf == 0.0:
            state_confidence_map = {
                "engaged": 0.85, "happy": 0.80, "confused": 0.75,
                "bored": 0.70, "frustrated": 0.72, "neutral": 0.65, "absent": 0.90,
            }
            raw_conf = state_confidence_map.get(result["state"], 0.65)
        result["confidence"] = max(0.0, min(1.0, float(raw_conf)))

        # Ensure required fields
        result.setdefault("signals", [])
        result.setdefault("suggestion", "")
        result.setdefault("coaching_action", "")
        # Validate session_moment
        valid_moments = {"good_to_advance", "needs_check_in", "take_a_break", "intervene_now", "keep_going"}
        if result.get("session_moment") not in valid_moments:
            # Infer a sensible default from state
            moment_map = {
                "engaged": "keep_going", "happy": "good_to_advance",
                "confused": "needs_check_in", "bored": "needs_check_in",
                "frustrated": "intervene_now", "neutral": "keep_going",
                "absent": "take_a_break",
            }
            result["session_moment"] = moment_map.get(result["state"], "keep_going")

        print(f"⚡ Groq → state={result['state']} moment={result['session_moment']} conf={result['confidence']:.2f}")
        return result

    except json.JSONDecodeError:
        return {"state": "neutral", "confidence": 0.65, "signals": [], "suggestion": "", "coaching_action": "", "session_moment": "keep_going"}
    except Exception as e:
        err = str(e)
        print(f"Groq error: {err}")
        return {"state": "error", "confidence": 0.0, "signals": [err[:120]], "suggestion": ""}


# ─── WebSocket Endpoint ───────────────────────────────────────────────────────

@app.websocket("/ws/engagement/{student_id}")
async def engagement_ws(websocket: WebSocket, student_id: str):
    await websocket.accept()
    trackers[student_id] = StudentStateTracker()
    tracker = trackers[student_id]
    loop = asyncio.get_event_loop()

    print(f"📡 Student connected: {student_id}")

    try:
        while True:
            data = await websocket.receive_text()
            payload = json.loads(data)

            frame_b64 = payload.get("frame")
            if not frame_b64:
                continue

            # Rate-limit calls — send last known state in between
            if not tracker.should_analyze():
                await websocket.send_text(json.dumps({
                    "student_id": student_id,
                    "type": "cached",
                    **tracker.current_state,
                    "trend": tracker.get_trend(),
                }))
                continue

            tracker.last_analysis_time = time.time()

            try:
                # Preprocess frame in thread pool
                _, b64_clean = await loop.run_in_executor(
                    executor,
                    preprocess_frame,
                    frame_b64.encode() if isinstance(frame_b64, str) else frame_b64
                )

                # Call Groq in thread pool
                result = await loop.run_in_executor(
                    executor,
                    analyze_frame_with_groq,
                    b64_clean
                )

                tracker.update(result)

                response = {
                    "student_id": student_id,
                    "type": "analysis",
                    "trend": tracker.get_trend(),
                    **result,
                }

                await websocket.send_text(json.dumps(response))

            except Exception as e:
                await websocket.send_text(json.dumps({
                    "student_id": student_id,
                    "type": "error",
                    "error": str(e)
                }))

    except WebSocketDisconnect:
        print(f"📴 Student disconnected: {student_id}")
        trackers.pop(student_id, None)


# ─── REST: Classroom Summary ──────────────────────────────────────────────────

@app.get("/classroom/summary")
async def classroom_summary():
    """Returns current engagement snapshot of all connected students."""
    summary = {}
    for sid, tracker in trackers.items():
        summary[sid] = {
            "current_state": tracker.current_state.get("state", "unknown"),
            "trend": tracker.get_trend(),
            "confidence": tracker.current_state.get("confidence", 0.0),
        }

    state_counts: dict[str, int] = {}
    for data in summary.values():
        s = data["trend"]
        state_counts[s] = state_counts.get(s, 0) + 1

    return {
        "students": summary,
        "total_connected": len(trackers),
        "state_distribution": state_counts,
        "alert": _check_for_alerts(state_counts, len(trackers)),
    }


def _check_for_alerts(counts: dict, total: int) -> str | None:
    """Flag when too many students are confused or bored."""
    if total == 0:
        return None
    confused_pct = counts.get("confused", 0) / total
    bored_pct = counts.get("bored", 0) / total
    if confused_pct >= 0.4:
        return f"⚠️ {int(confused_pct*100)}% of students appear confused — consider pausing to clarify."
    if bored_pct >= 0.5:
        return f"⚠️ {int(bored_pct*100)}% of students appear disengaged — try an interactive activity."
    return None


@app.get("/health")
async def health():
    return {"status": "ok", "connected_students": len(trackers), "engine": "groq"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
