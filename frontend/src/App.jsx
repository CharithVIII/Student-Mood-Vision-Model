import React, { useState, useRef, useEffect, useCallback } from 'react';
import Webcam from 'react-webcam';
import './index.css';

const STATE_COLORS = {
  engaged:    { bg: '#10b981', glow: 'rgba(16,185,129,0.35)', icon: '⚡', label: 'In the Zone' },
  happy:      { bg: '#f59e0b', glow: 'rgba(245,158,11,0.35)', icon: '🙌', label: 'Loving It' },
  confused:   { bg: '#3b82f6', glow: 'rgba(59,130,246,0.35)', icon: '🤔', label: 'Needs Clarity' },
  bored:      { bg: '#a855f7', glow: 'rgba(168,85,247,0.35)', icon: '😴', label: 'Drifting Off' },
  frustrated: { bg: '#ef4444', glow: 'rgba(239,68,68,0.35)',  icon: '😤', label: 'Hit a Wall' },
  neutral:    { bg: '#64748b', glow: 'rgba(100,116,139,0.35)',icon: '😐', label: 'Listening' },
  absent:     { bg: '#475569', glow: 'rgba(71,85,105,0.35)',  icon: '👻', label: 'Away' },
  error:      { bg: '#ef4444', glow: 'rgba(239,68,68,0.35)',  icon: '⚠️', label: 'Error' },
};

const SESSION_MOMENTS = {
  good_to_advance: { icon: '🚀', label: 'Good to Advance', color: '#10b981', tip: 'Student is ready — introduce the next concept.' },
  keep_going:      { icon: '▶️', label: 'Keep Going',      color: '#64748b', tip: 'Continue at the current pace.' },
  needs_check_in:  { icon: '💬', label: 'Check In',        color: '#3b82f6', tip: 'Pause and ask if they need clarification.' },
  take_a_break:    { icon: '☕', label: 'Take a Break',    color: '#f59e0b', tip: 'A short break may help them refocus.' },
  intervene_now:   { icon: '🆘', label: 'Intervene Now',   color: '#ef4444', tip: 'Student needs immediate help — stop and assist.' },
};

const ALERT_STATES = {
  confused:   { threshold: 20, message: 'Student has been confused for 20s — ask "What part is unclear?"', color: '#3b82f6', icon: '🤔' },
  bored:      { threshold: 20, message: 'Student is drifting off — try an interactive coding challenge!',   color: '#a855f7', icon: '😴' },
  frustrated: { threshold: 15, message: 'Student is stuck — offer a hint or pair-code with them.',          color: '#ef4444', icon: '😤' },
  absent:     { threshold: 15, message: 'Student has been away for 15s — check if they\'re still there.',   color: '#475569', icon: '👻' },
};

const WS_BASE = import.meta.env.VITE_BACKEND_WS_URL || 'ws://127.0.0.1:8001';
const WS_URL = (id) => `${WS_BASE}/ws/engagement/${id}`;
const WS_RECONNECT_MS = 3000;

function useAutoReconnectWS(url, { onMessage }) {
  const wsRef          = useRef(null);
  const reconnectTimer = useRef(null);
  const mountedRef     = useRef(true);
  const [connected, setConnected]   = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const connect = useCallback(() => {
    if (!mountedRef.current) return;
    const ws = new WebSocket(url);
    wsRef.current = ws;
    ws.onopen  = () => { if (mountedRef.current) { setConnected(true); setRetryCount(0); } };
    ws.onmessage = (e) => { if (mountedRef.current) onMessage?.(e); };
    ws.onclose = () => {
      if (!mountedRef.current) return;
      setConnected(false);
      reconnectTimer.current = setTimeout(() => { setRetryCount(c => c + 1); connect(); }, WS_RECONNECT_MS);
    };
    ws.onerror = () => ws.close();
  }, [url, onMessage]);

  useEffect(() => {
    mountedRef.current = true;
    connect();
    return () => { mountedRef.current = false; clearTimeout(reconnectTimer.current); wsRef.current?.close(); };
  }, [connect]);

  const send = useCallback((data) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(data);
  }, []);

  return { connected, send, retryCount };
}

export default function App() {
  const webcamRef       = useRef(null);
  const intervalRef     = useRef(null);
  const alertTimerRef   = useRef(null);
  const currentStateRef = useRef(null);
  const studentId       = useRef(`student-${Math.floor(Math.random() * 10000)}`);

  const [isStreaming, setIsStreaming]       = useState(false);
  const [engagementData, setEngagementData] = useState(null);
  const [alert, setAlert]                   = useState(null);
  const [sessionLog, setSessionLog]         = useState([]); // [{time, state, moment}]

  const handleMessage = useCallback((event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'error' || data.error) { setEngagementData({ error: data.error }); return; }
      if (data.type === 'analysis' || data.type === 'cached') {
        setEngagementData(data);
        if (data.type === 'analysis') {
          setSessionLog(prev => [...prev.slice(-19), {
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            state: data.state,
            moment: data.session_moment,
          }]);
        }
      }
    } catch (err) { console.error('WS parse error', err); }
  }, []);

  const { connected, send, retryCount } = useAutoReconnectWS(WS_URL(studentId.current), { onMessage: handleMessage });

  const captureAndSend = useCallback(() => {
    if (webcamRef.current) {
      const img = webcamRef.current.getScreenshot();
      if (img) send(JSON.stringify({ frame: img }));
    }
  }, [send]);

  useEffect(() => {
    if (isStreaming) { intervalRef.current = setInterval(captureAndSend, 3000); }
    else { clearInterval(intervalRef.current); }
    return () => clearInterval(intervalRef.current);
  }, [isStreaming, captureAndSend]);

  // ── Alert logic ───────────────────────────────────────────────────────────
  useEffect(() => {
    const state = engagementData?.state;
    if (!state || engagementData?.error) { clearTimeout(alertTimerRef.current); return; }
    const alertCfg = ALERT_STATES[state];
    if (state !== currentStateRef.current) {
      clearTimeout(alertTimerRef.current);
      setAlert(null);
      currentStateRef.current = state;
      if (alertCfg) {
        alertTimerRef.current = setTimeout(() => {
          setAlert({ message: alertCfg.message, color: alertCfg.color, icon: alertCfg.icon });
        }, alertCfg.threshold * 1000);
      }
    }
  }, [engagementData?.state]);

  const toggleStream = () => {
    setIsStreaming(prev => !prev);
    if (isStreaming) { setEngagementData(null); setAlert(null); setSessionLog([]); clearTimeout(alertTimerRef.current); currentStateRef.current = null; }
  };

  const state      = engagementData?.state;
  const palette    = STATE_COLORS[state] || STATE_COLORS.neutral;
  const confidence = engagementData?.confidence || 0;
  const moment     = engagementData?.session_moment;
  const momentCfg  = SESSION_MOMENTS[moment];

  return (
    <div className="app-container">
      {/* Alert Banner */}
      {alert && (
        <div className="alert-banner" style={{ borderColor: alert.color, background: `${alert.color}18` }}>
          <span className="alert-icon">{alert.icon}</span>
          <span className="alert-text">{alert.message}</span>
          <button className="alert-dismiss" onClick={() => setAlert(null)}>✕</button>
        </div>
      )}

      {/* Header */}
      <header>
        <h1>AuraSense</h1>
        <p className="subtitle">Coding Instructor AI · 1-on-1 Session Monitor · Groq AI</p>
      </header>

      <div className="split-layout">
        {/* ── LEFT: Camera ── */}
        <div className="camera-col">
          <div className="video-wrapper">
            {isStreaming ? (
              <div style={{ position: 'relative', width: '100%' }}>
                <Webcam
                  ref={webcamRef} audio={false} screenshotFormat="image/jpeg"
                  videoConstraints={{ facingMode: 'user' }}
                  style={{ width: '100%', height: 'auto', display: 'block', borderRadius: '12px' }}
                />
                {state && (
                  <div className="state-badge" style={{ background: palette.bg, boxShadow: `0 0 16px ${palette.glow}` }}>
                    <span>{palette.icon}</span>
                    <span>{palette.label}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="camera-off">
                <div className="camera-off-icon">📷</div>
                <p>Student camera is off</p>
              </div>
            )}
          </div>

          <div className="camera-controls">
            <div className="status-indicator">
              <div className={`dot ${connected ? 'connected' : ''}`} />
              <span>
                {connected ? (isStreaming ? 'Session Active' : 'Ready') : retryCount > 0 ? `Reconnecting… (${retryCount})` : 'Connecting…'}
              </span>
            </div>
            <button className="start-btn" onClick={toggleStream}>
              {isStreaming ? '🔴 End Session' : '▶️ Start Session'}
            </button>
          </div>

          {/* Session Log */}
          {sessionLog.length > 0 && (
            <div className="session-log">
              <p className="block-label">Recent Activity</p>
              <div className="log-list">
                {[...sessionLog].reverse().slice(0, 8).map((entry, i) => {
                  const p = STATE_COLORS[entry.state] || STATE_COLORS.neutral;
                  return (
                    <div key={i} className="log-entry">
                      <span className="log-time">{entry.time}</span>
                      <span className="log-state" style={{ color: p.bg }}>
                        {p.icon} {p.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* ── RIGHT: Instructor Panel ── */}
        <div className="analysis-col">
          <div className="analysis-panel">
            <h2 className="panel-title">👨‍🏫 Instructor Panel</h2>

            {!engagementData && (
              <div className="panel-empty">
                <div className="empty-icon">💻</div>
                <p>Start the session to see<br/>real-time student insights</p>
              </div>
            )}

            {engagementData?.error && (
              <div className="error-box"><strong>⚠️ Error</strong><p>{engagementData.error}</p></div>
            )}

            {state && !engagementData?.error && (
              <>
                {/* Student state card */}
                <div className="big-state" style={{
                  background: `linear-gradient(135deg, ${palette.bg}20, ${palette.bg}08)`,
                  border: `1px solid ${palette.bg}50`,
                  boxShadow: `0 0 30px ${palette.glow}`,
                }}>
                  <div className="big-state-icon">{palette.icon}</div>
                  <div>
                    <div className="big-state-label" style={{ color: palette.bg }}>{palette.label}</div>
                    <div className="big-state-sublabel" style={{ color: palette.bg + 'aa' }}>
                      {state.charAt(0).toUpperCase() + state.slice(1)}
                    </div>
                  </div>
                  {engagementData?.type === 'analysis' && <div className="live-badge">⚡ LIVE</div>}
                </div>

                {/* Session Moment — the most prominent action */}
                {momentCfg && (
                  <div className="moment-card" style={{
                    borderColor: momentCfg.color,
                    background: `${momentCfg.color}12`,
                  }}>
                    <div className="moment-header">
                      <span className="moment-icon">{momentCfg.icon}</span>
                      <div>
                        <div className="moment-label" style={{ color: momentCfg.color }}>{momentCfg.label}</div>
                        <div className="moment-desc">{momentCfg.tip}</div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Coaching Action — direct AI instruction */}
                {engagementData?.coaching_action && (
                  <div className="coaching-action-box">
                    <p className="block-label">🎯 Do This Now</p>
                    <p className="coaching-action-text">"{engagementData.coaching_action}"</p>
                  </div>
                )}

                {/* Confidence */}
                <div className="metric-block">
                  <div className="metric-row">
                    <span className="metric-label">Detection Confidence</span>
                    <span className="metric-value" style={{ color: palette.bg }}>{(confidence * 100).toFixed(0)}%</span>
                  </div>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${confidence * 100}%`, background: palette.bg }} />
                  </div>
                </div>

                {/* Trend */}
                {engagementData?.trend && (
                  <div className="metric-block">
                    <div className="metric-row">
                      <span className="metric-label">Session Trend</span>
                      <span className="metric-value" style={{ color: STATE_COLORS[engagementData.trend]?.bg || palette.bg }}>
                        {STATE_COLORS[engagementData.trend]?.icon} {STATE_COLORS[engagementData.trend]?.label || engagementData.trend}
                      </span>
                    </div>
                  </div>
                )}

                {/* Visual signals */}
                {engagementData?.signals?.length > 0 && (
                  <div className="signals-block">
                    <p className="block-label">👁 What I'm Seeing</p>
                    <ul className="signals-list">
                      {engagementData.signals.map((sig, i) => <li key={i}>{sig}</li>)}
                    </ul>
                  </div>
                )}

                {/* Full suggestion */}
                {engagementData?.suggestion && (
                  <div className="suggestion-box">
                    <p className="block-label">💡 Instructor Note</p>
                    <p className="suggestion-text">{engagementData.suggestion}</p>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
