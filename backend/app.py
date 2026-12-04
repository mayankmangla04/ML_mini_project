"""
backend/app.py
==============
FastAPI service exposing health, session lifecycle, and live webcam frame
inference endpoints backed by the existing OpenCV + MediaPipe + Random Forest pipeline.
"""

from __future__ import annotations

import base64
import json
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from config.settings import TEMPORAL_WINDOW_SECONDS
from backend.routes.geo_routes import router as geo_router
from backend.runtime_check import inspect_runtime_libraries
from backend.session_manager import SessionManager, SharedMLResources

MAX_FRAME_BYTES = int(os.getenv("MAX_FRAME_BYTES", str(2 * 1024 * 1024)))  # 2 MB max upload


def _parse_allowed_origins() -> list[str]:
    raw = os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


def _decode_image_bytes(image_bytes: bytes) -> np.ndarray:
    if not image_bytes:
        raise ValueError("Empty image payload.")
    if len(image_bytes) > MAX_FRAME_BYTES:
        raise OverflowError(f"Uploaded frame exceeds maximum allowed size ({MAX_FRAME_BYTES} bytes).")
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        raise ValueError("Unable to decode image bytes as a valid image.")
    return frame


def _decode_base64_image(data_url_or_b64: str) -> np.ndarray:
    payload = data_url_or_b64.strip()
    if "," in payload and payload.startswith("data:"):
        payload = payload.split(",", 1)[1]
    if len(payload) > MAX_FRAME_BYTES * 2:
        raise OverflowError("Base64 image payload exceeds maximum allowed size.")
    try:
        raw_bytes = base64.b64decode(payload, validate=True)
    except Exception as exc:
        raise ValueError(f"Invalid base64 image string: {exc}") from exc
    return _decode_image_bytes(raw_bytes)


@asynccontextmanager
async def lifespan(app: FastAPI):
    ttl_seconds = float(os.getenv("SESSION_TTL_SECONDS", "1800"))
    shared_resources = SharedMLResources()
    session_manager = SessionManager(shared_resources, ttl_seconds=ttl_seconds)

    app.state.shared_resources = shared_resources
    app.state.session_manager = session_manager
    yield


app = FastAPI(
    title="Driver Fatigue & Safety Platform API",
    version="1.0.0",
    description="Web backend reusing the existing MediaPipe + OpenCV + Random Forest driver safety pipeline.",
    lifespan=lifespan,
)

allowed_origins = _parse_allowed_origins()
allowed_origin_regex = os.getenv("ALLOWED_ORIGIN_REGEX", "").strip() or None

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=allowed_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(geo_router)


class CreateSessionRequest(BaseModel):
    session_id: Optional[str] = None
    audio_enabled: bool = True
    window_seconds: float = TEMPORAL_WINDOW_SECONDS


class UpdateSessionRequest(BaseModel):
    audio_enabled: bool


class Base64FrameRequest(BaseModel):
    session_id: Optional[str] = None
    image_base64: str
    mirror: bool = False


@app.get("/api/health")
def health_check():
    shared: SharedMLResources = app.state.shared_resources
    manager: SessionManager = app.state.session_manager
    compat = shared.compatibility_report
    return {
        "status": (
            "ok"
            if shared.face_detector is not None
            and compat.get("model_loaded")
            and compat.get("self_test_passed")
            else "degraded"
        ),
        "python_version": sys.version.split()[0],
        "opencv_version": cv2.__version__,
        "face_detector_loaded": shared.face_detector is not None,
        "model_compatibility": compat,
        "runtime_libraries": inspect_runtime_libraries(),
        "active_sessions": manager.active_session_count(),
    }


@app.post("/api/monitor/session")
def create_monitoring_session(payload: CreateSessionRequest | None = None):
    manager: SessionManager = app.state.session_manager
    req = payload or CreateSessionRequest()
    session = manager.create_session(
        session_id=req.session_id,
        audio_enabled=req.audio_enabled,
        window_seconds=req.window_seconds,
    )
    return {
        "session_id": session.session_id,
        "created_at": session.created_at,
        "audio_enabled": session.warning_manager.enable_audio,
        "window_seconds": session.window_seconds,
    }


@app.post("/api/monitor/session/{session_id}/reset")
def reset_monitoring_session(session_id: str):
    manager: SessionManager = app.state.session_manager
    session = manager.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Monitoring session not found.")
    session.reset()
    return {"session_id": session_id, "status": "reset"}


@app.post("/api/monitor/session/{session_id}/acknowledge")
def acknowledge_monitoring_alarm(session_id: str):
    manager: SessionManager = app.state.session_manager
    session = manager.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Monitoring session not found.")
    return session.acknowledge_alarm()


@app.patch("/api/monitor/session/{session_id}")
def update_monitoring_session(session_id: str, payload: UpdateSessionRequest):
    manager: SessionManager = app.state.session_manager
    session = manager.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Monitoring session not found.")
    session.set_audio_enabled(payload.audio_enabled)
    return {"session_id": session_id, "audio_enabled": payload.audio_enabled}


@app.delete("/api/monitor/session/{session_id}")
def delete_monitoring_session(session_id: str):
    manager: SessionManager = app.state.session_manager
    deleted = manager.delete_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Monitoring session not found.")
    return {"session_id": session_id, "status": "deleted"}


@app.post("/api/monitor/frame")
async def process_uploaded_frame(
    file: UploadFile = File(...),
    session_id: Optional[str] = Form(default=None),
    mirror: bool = Form(default=False),
):
    raw_bytes = await file.read(MAX_FRAME_BYTES + 1)
    try:
        frame = _decode_image_bytes(raw_bytes)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    manager: SessionManager = app.state.session_manager
    session = manager.get_or_create_session(session_id)
    result = await run_in_threadpool(session.process_frame, frame, mirror)
    return result


@app.post("/api/monitor/frame-base64")
async def process_base64_frame(payload: Base64FrameRequest):
    try:
        frame = _decode_base64_image(payload.image_base64)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    manager: SessionManager = app.state.session_manager
    session = manager.get_or_create_session(payload.session_id)
    result = await run_in_threadpool(session.process_frame, frame, payload.mirror)
    return result


@app.websocket("/ws/monitor/{session_id}")
async def monitor_websocket(websocket: WebSocket, session_id: str):
    await websocket.accept()
    manager: SessionManager = app.state.session_manager
    session = manager.get_or_create_session(session_id)

    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break

            frame = None
            mirror = False

            if message.get("bytes") is not None:
                try:
                    frame = _decode_image_bytes(message["bytes"])
                except (ValueError, OverflowError) as exc:
                    await websocket.send_json({"error": str(exc)})
                    continue
            elif message.get("text") is not None:
                try:
                    data = json.loads(message["text"])
                except json.JSONDecodeError:
                    await websocket.send_json({"error": "Invalid JSON message."})
                    continue

                msg_type = data.get("type", "frame")
                if msg_type == "reset":
                    session.reset()
                    await websocket.send_json({"type": "reset_ack", "session_id": session_id})
                    continue
                if msg_type == "audio":
                    enabled = bool(data.get("enabled", True))
                    session.set_audio_enabled(enabled)
                    await websocket.send_json(
                        {"type": "audio_ack", "session_id": session_id, "audio_enabled": enabled}
                    )
                    continue
                if msg_type == "acknowledge":
                    ack_info = session.acknowledge_alarm()
                    await websocket.send_json({"type": "acknowledge_ack", **ack_info})
                    continue

                image_b64 = data.get("image_base64")
                mirror = bool(data.get("mirror", False))
                if not image_b64:
                    await websocket.send_json({"error": "Missing image_base64 payload."})
                    continue
                try:
                    frame = _decode_base64_image(image_b64)
                except (ValueError, OverflowError) as exc:
                    await websocket.send_json({"error": str(exc)})
                    continue

            if frame is not None:
                result = await run_in_threadpool(session.process_frame, frame, mirror)
                await websocket.send_json(result)
    except WebSocketDisconnect:
        pass
