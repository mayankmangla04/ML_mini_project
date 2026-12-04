"""
backend/test_stage1.py
======================
Stage 1 verification tests for FastAPI startup, model serialization compatibility,
per-session isolation, HTTP frame uploads, WebSocket streaming, and desktop module intactness.
"""

import base64
import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.app import app


def _make_jpeg_bytes(width=320, height=240):
    img = np.zeros((height, width, 3), dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok, "Failed to encode synthetic JPEG frame"
    return buf.tobytes()


def run_tests():
    jpeg_bytes = _make_jpeg_bytes()
    b64_frame = "data:image/jpeg;base64," + base64.b64encode(jpeg_bytes).decode("ascii")

    with TestClient(app) as client:
        # 1. Health & model compatibility
        resp = client.get("/api/health")
        assert resp.status_code == 200, resp.text
        health = resp.json()
        print("HEALTH:", health)
        assert health["status"] == "ok"
        assert health["face_detector_loaded"] is True
        assert health["model_compatibility"]["model_loaded"] is True
        assert health["model_compatibility"]["self_test_passed"] is True

        # 2. Isolated sessions
        s1 = client.post("/api/monitor/session", json={"audio_enabled": True}).json()["session_id"]
        s2 = client.post("/api/monitor/session", json={"audio_enabled": False}).json()["session_id"]
        assert s1 != s2

        # 3. HTTP multipart frame upload to session 1
        r1 = client.post(
            "/api/monitor/frame",
            data={"session_id": s1, "mirror": "false"},
            files={"file": ("frame.jpg", jpeg_bytes, "image/jpeg")},
        )
        assert r1.status_code == 200, r1.text
        d1 = r1.json()
        assert d1["session_id"] == s1
        assert d1["frame_count"] == 1
        assert d1["warning"]["audio_enabled"] is True

        # Verify session 2 remains independent (frame_count == 1, audio_enabled == False)
        r2 = client.post(
            "/api/monitor/frame-base64",
            json={"session_id": s2, "image_base64": b64_frame, "mirror": False},
        )
        assert r2.status_code == 200, r2.text
        d2 = r2.json()
        assert d2["session_id"] == s2
        assert d2["frame_count"] == 1
        assert d2["warning"]["audio_enabled"] is False

        # 4. Invalid image payload returns 400
        bad = client.post(
            "/api/monitor/frame",
            data={"session_id": s1},
            files={"file": ("bad.jpg", b"not-an-image", "image/jpeg")},
        )
        assert bad.status_code == 400

        # 5. WebSocket streaming & control messages
        with client.websocket_connect(f"/ws/monitor/{s1}") as ws:
            ws.send_bytes(jpeg_bytes)
            ws_res = ws.receive_json()
            assert ws_res["session_id"] == s1
            assert ws_res["frame_count"] == 2

            ws.send_json({"type": "audio", "enabled": False})
            ack = ws.receive_json()
            assert ack["type"] == "audio_ack" and ack["audio_enabled"] is False

            ws.send_json({"type": "reset"})
            reset_ack = ws.receive_json()
            assert reset_ack["type"] == "reset_ack"

        # 6. Session delete
        del_res = client.delete(f"/api/monitor/session/{s2}")
        assert del_res.status_code == 200

    # 7. Verify desktop modules still import cleanly
    import src.camera_app  # noqa: F401
    import main  # noqa: F401
    import webcam_test  # noqa: F401
    print("ALL STAGE 1 TESTS PASSED")


if __name__ == "__main__":
    run_tests()
