# Production Deployment Guide (GitHub + Render + Vercel)

This document explains how to deploy the **Driver Safety Platform** web application while keeping the existing desktop application (`main.py`, `webcam_test.py`) untouched.

> **Educational Prototype Disclaimer**: This application is an educational prototype and is **not** a certified driver-safety, medical, or ADAS device.

---

## Pre-Deployment Checklist

1. **Required model assets tracked in Git**:
   - `models/fatigue_binary_model.joblib` (~7.0 MB)
   - `models/model_metadata.json` (~1.7 KB)
   - `models/face_landmarker.task` (~3.6 MB)
2. **Excluded from Git (`.gitignore`)**:
   - `.venv/`, `venv/`, `frontend/node_modules/`, `frontend/dist/`, `.env`, `.env.local`, datasets, logs.
3. **Key Compatibility Notes**:
   - `models/fatigue_binary_model.joblib` was trained with `scikit-learn==1.9.1`, which requires Python `>= 3.11`. `backend/Dockerfile` pins `python:3.12.8-slim-bookworm`.
   - `mediapipe` dynamically links against Linux OpenGL/GLib system libraries (`libGLESv2.so.2`, `libEGL.so.1`, `libGL.so.1`, `libglib-2.0.so.0`) inside `mediapipe/tasks/python/core/mediapipe_c_bindings.py`. Render's native Python runtime does not include `libGLESv2.so.2` or allow `apt-get`, so the backend uses `runtime: docker` with `backend/Dockerfile`, which installs `libgles2`, `libegl1`, `libgl1`, `libglib2.0-0`, and `libgomp1` before installing Python dependencies.
   - `mediapipe` installs `opencv-contrib-python` by default. `backend/Dockerfile` swaps it for `opencv-contrib-python-headless` so headless Linux containers do not pull GUI X11 dependencies.
   - Browser webcam frames are captured client-side via `navigator.mediaDevices.getUserMedia()` and uploaded via HTTPS (`POST /api/monitor/frame`). The Render backend never calls `cv2.VideoCapture`.

---

## Step A: Push Final Code to GitHub

Review changes and push to your GitHub repository:

```powershell
git status
git add .
git commit -m "Add FastAPI web backend, React frontend, and Vercel/Render deployment config"
git push origin main
```

---

## Step B–E: Deploy Backend to Render

1. Log in to **Render** (`https://dashboard.render.com`) and deploy via **New +** → **Blueprint** (recommended, reads `render.yaml` automatically) or **New +** → **Web Service**.
2. Connect your GitHub repository: `mayankmangla04/ML_mini_project`.
3. If configuring manually as a **Web Service** (or if migrating an earlier native Python service that failed with `libGLESv2.so.2` missing):
   - **Language / Runtime**: `Docker`
   - **Root Directory**: leave blank (repository root so `backend/`, `src/`, `config/`, and `models/` are all accessible)
   - **Dockerfile Path**: `backend/Dockerfile`
   - **Docker Context**: `.`
   - **Health Check Path**: `/api/health`
4. Set **Environment Variables** on Render:
   - `ALLOWED_ORIGINS` = `http://localhost:5173,http://127.0.0.1:5173` *(update after Vercel deploy in Step I)*
   - `ALLOWED_ORIGIN_REGEX` = *(leave blank)*
   - `SESSION_TTL_SECONDS` = `1800`
   - `MAX_FRAME_BYTES` = `2097152`
5. Click **Create Web Service** and wait for the build to complete.
6. Verify your Render health endpoint in a browser or terminal:
   ```text
   https://<YOUR-RENDER-BACKEND>.onrender.com/api/health
   ```
   Confirm `status: "ok"`, `model_loaded: true`, and `self_test_passed: true`.

---

## Step F–H: Deploy Frontend to Vercel

1. Log in to **Vercel** (`https://vercel.com`) and click **Add New...** → **Project**.
2. Import `mayankmangla04/ML_mini_project`.
3. Configure Project Settings:
   - **Framework Preset**: `Vite`
   - **Root Directory**: `frontend`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
4. Add **Environment Variable** in Vercel:
   - `VITE_API_BASE_URL` = `https://<YOUR-RENDER-BACKEND>.onrender.com` *(no trailing slash)*
5. Click **Deploy** and note your assigned public URL (e.g., `https://driver-safety-platform.vercel.app`).
   - `frontend/vercel.json` handles SPA rewrites so direct refreshes on `/journey`, `/monitoring`, `/stops`, and `/budget` work cleanly.

---

## Step I: Lock Down Production CORS on Render

1. Return to your Render Web Service → **Environment**.
2. Update `ALLOWED_ORIGINS` to include your exact deployed Vercel URL:
   ```text
   https://<YOUR-VERCEL-APP>.vercel.app,http://localhost:5173,http://127.0.0.1:5173
   ```
3. Save changes and let Render redeploy/restart.

---

## Step J: Final Production Verification Checklist

Open `https://<YOUR-VERCEL-APP>.vercel.app` and verify:
- [ ] Header shows `ML API Online` (green) from `GET /api/health`.
- [ ] Direct browser refresh works on `/`, `/journey`, `/monitoring`, `/stops`, `/budget`.
- [ ] Journey Planner searches locations (`Mathura, India` → `New Delhi, India`), computes OSRM route, and renders Leaflet map.
- [ ] Smart Rest Stops loads corridor POIs and category/sort filters work.
- [ ] Budget Planner updates fuel estimates and charts in `₹`.
- [ ] Live Monitoring requests browser webcam permission, streams frames (`POST /api/monitor/frame`), updates EAR/MAR/Head Pose/PERCLOS/Random Forest classification, and plays Web Audio warning chimes cleanly.
