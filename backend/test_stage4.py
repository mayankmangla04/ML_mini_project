"""
backend/test_stage4.py
======================
Stage 4 verification tests:
- JPEG multipart frame upload & base64 frame upload
- Valid and invalid image handling
- Independent per-session isolation (frame_count, audio_enabled, temporal/smoothing state)
- Genuine Random Forest prediction & WarningManager state evaluation
- Audio enable/disable toggle, session reset, and deletion cleanup
- Processing FPS calculation across consecutive frames
"""

from __future__ import annotations

import base64
import time

import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.app import app


def _make_jpeg_bytes(width=480, height=360, fill=0):
    img = np.full((height, width, 3), fill, dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return buf.tobytes()


def run_tests():
    jpeg_a = _make_jpeg_bytes(fill=15)
    jpeg_b = _make_jpeg_bytes(fill=40)
    b64_a = "data:image/jpeg;base64," + base64.b64encode(jpeg_a).decode("ascii")

    with TestClient(app) as client:
        # 1. Create two isolated sessions with different audio preferences
        s1 = client.post("/api/monitor/session", json={"audio_enabled": True}).json()["session_id"]
        s2 = client.post("/api/monitor/session", json={"audio_enabled": False}).json()["session_id"]
        assert s1 != s2

        # 2. Upload consecutive JPEG frames to session 1 & verify FPS + frame_count
        r1 = client.post(
            "/api/monitor/frame",
            data={"session_id": s1, "mirror": "false"},
            files={"file": ("f1.jpg", jpeg_a, "image/jpeg")},
        )
        assert r1.status_code == 200, r1.text
        d1 = r1.json()
        assert d1["frame_count"] == 1
        assert d1["processing_fps"] == 0.0
        assert d1["warning"]["audio_enabled"] is True
        assert d1["warning"]["state"] == "UNAVAILABLE"
        assert d1["prediction"]["is_available"] is False

        time.sleep(0.08)
        r2 = client.post(
            "/api/monitor/frame",
            data={"session_id": s1, "mirror": "false"},
            files={"file": ("f2.jpg", jpeg_b, "image/jpeg")},
        )
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["frame_count"] == 2
        assert d2["processing_fps"] > 0.0

        # 3. Upload base64 frame to session 2 & verify isolation
        r_s2 = client.post(
            "/api/monitor/frame-base64",
            json={"session_id": s2, "image_base64": b64_a, "mirror": False},
        )
        assert r_s2.status_code == 200, r_s2.text
        d_s2 = r_s2.json()
        assert d_s2["session_id"] == s2
        assert d_s2["frame_count"] == 1
        assert d_s2["warning"]["audio_enabled"] is False

        # 4. Invalid image payloads return HTTP 400
        bad_file = client.post(
            "/api/monitor/frame",
            data={"session_id": s1},
            files={"file": ("corrupt.jpg", b"invalid-jpeg-bytes", "image/jpeg")},
        )
        assert bad_file.status_code == 400

        bad_b64 = client.post(
            "/api/monitor/frame-base64",
            json={"session_id": s1, "image_base64": "not-valid-base64!"},
        )
        assert bad_b64.status_code == 400

        # 4b. Oversized frame payload rejected with HTTP 413
        oversized = client.post(
            "/api/monitor/frame",
            data={"session_id": s1},
            files={"file": ("huge.jpg", b"x" * (2 * 1024 * 1024 + 64), "image/jpeg")},
        )
        assert oversized.status_code == 413

        # 5. Toggle audio state on session 1
        patch_off = client.patch(f"/api/monitor/session/{s1}", json={"audio_enabled": False})
        assert patch_off.status_code == 200 and patch_off.json()["audio_enabled"] is False

        patch_on = client.patch(f"/api/monitor/session/{s1}", json={"audio_enabled": True})
        assert patch_on.status_code == 200 and patch_on.json()["audio_enabled"] is True

        # 6. Verify genuine ML prediction + WarningManager state inside session pipeline
        manager = app.state.session_manager
        sess1 = manager.get_session(s1)
        assert sess1 is not None

        genuine_drowsy = sess1.model_predictor.predict(
            {
                "left_ear": 0.14,
                "right_ear": 0.14,
                "ear": 0.14,
                "mar": 0.62,
                "yaw": 3.0,
                "pitch": 8.0,
                "roll": 1.0,
            }
        )
        assert genuine_drowsy["is_available"] is True
        assert genuine_drowsy["predicted_label"] == "Drowsy"
        assert genuine_drowsy["probabilities"]["Drowsy"] > 65.0

        tmet = sess1.temporal_monitor.update(
            {
                "left_ear": 0.14,
                "right_ear": 0.14,
                "ear": 0.14,
                "mar": 0.62,
                "yaw": 3.0,
                "pitch": 8.0,
                "roll": 1.0,
            },
            genuine_drowsy,
            time.perf_counter(),
        )
        warn = sess1.warning_manager.update(tmet, genuine_drowsy, time.perf_counter())
        assert warn["state"] == "WARNING"
        assert warn["audio_played"] is True

        # Session 2 smoothed_probabilities must remain completely unaffected by Session 1
        sess2 = manager.get_session(s2)
        assert sess2 is not None and sess2.model_predictor.smoothed_probabilities is None

        # 7. Session reset clears frame count and temporal buffers
        reset_res = client.post(f"/api/monitor/session/{s1}/reset")
        assert reset_res.status_code == 200
        assert sess1.frame_count == 0
        assert len(sess1.temporal_monitor.observations) == 0

        # 8. Delete sessions & confirm 404 on subsequent reset
        assert client.delete(f"/api/monitor/session/{s1}").status_code == 200
        assert client.delete(f"/api/monitor/session/{s2}").status_code == 200
        assert client.post(f"/api/monitor/session/{s1}/reset").status_code == 404

    print("ALL STAGE 4 TESTS PASSED")


if __name__ == "__main__":
    run_tests()
