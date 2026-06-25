# Student Mood Vision Model

A two-part app for instructor-facing emotion and engagement monitoring using webcam video and a FastAPI backend.

- `frontend/` contains the React + Vite UI.
- `backend/` contains the FastAPI WebSocket server and Groq-powered analysis.

## Render.com Deployment

### Backend Service

1. Create a new **Web Service** on Render.
2. Link your GitHub repository `CharithVIII/Student-Mood-Vision-Model`.
3. Set the root directory to `backend`.
4. Use the following build and start commands:

```bash
pip install -r requirements.txt
```

```bash
uvicorn main:app --host 0.0.0.0 --port $PORT
```

5. Add any required environment variables:
- `GROQ_API_KEY` (if you want to override the default key)

### Frontend Static Site

1. Create a new **Static Site** on Render.
2. Link the same GitHub repository.
3. Set the root directory to `frontend`.
4. Use the following build command:

```bash
npm install
npm run build
```

5. Set the publish directory to:

```bash
dist
```

6. Add one environment variable to point to the backend WebSocket host:

```bash
VITE_BACKEND_WS_URL=ws://<your-backend-service>.onrender.com
```

> If your backend service is running on `https://mood-backend.onrender.com`, then set:
> `VITE_BACKEND_WS_URL=wss://mood-backend.onrender.com`

### Local Development

Backend:

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8001
```

Frontend:

```bash
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

### Notes

- The frontend uses `VITE_BACKEND_WS_URL` to connect to the backend WebSocket endpoint.
- Render static sites are ideal for the frontend build output.
- WebSockets are handled by the backend service, so the frontend can run as a static site while connecting to the backend URI.
