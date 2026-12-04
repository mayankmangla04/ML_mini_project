"""
backend/session_manager.py
==========================
Thread-safe shared ML model resources and isolated per-session monitoring state
wrapping the existing src/ computer vision, ML, temporal, and warning modules.
"""

from __future__ import annotations

import os
import sys
import time
import uuid
import threading
from collections import deque
from pathlib import Path
from typing import Any, Dict, Optional

import numpy as np
import sklearn

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from config.settings import MODEL_PATH, TEMPORAL_WINDOW_SECONDS, WARNING_COOLDOWN_SECONDS
from src.face_detector import FaceDetector
from src.face_tracker import FaceTracker
from src.feature_extractor import FeatureExtractor
from src.model_predictor import ModelPredictor
from src.temporal_monitor import TemporalMonitor
from src.warning_manager import WarningManager


class WebWarningManager(WarningManager):
    """
    Reuses WarningManager thresholds and cooldown logic for web sessions without
    invoking desktop winsound.Beep on the server; clients play audio alerts via Web Audio.
    """

    def _play_alert_sound_async(self, frequency=1200, duration=350):
        return


class SharedMLResources:
    """
    Holds heavy, read-only/thread-locked ML & MediaPipe resources loaded once at startup.
    """

    def __init__(self):
        self.detector_lock = threading.Lock()
        self.face_detector = FaceDetector(model_path=MODEL_PATH)
        self.base_predictor = ModelPredictor()
        self.compatibility_report = self._verify_model_compatibility()

    def _verify_model_compatibility(self) -> Dict[str, Any]:
        report: Dict[str, Any] = {
            "sklearn_runtime_version": sklearn.__version__,
            "model_loaded": bool(self.base_predictor.is_loaded),
            "model_file": os.path.basename(self.base_predictor.model_path),
            "class_labels": list(self.base_predictor.class_labels),
            "self_test_passed": False,
            "error": None,
        }

        if not self.base_predictor.is_loaded or self.base_predictor.model is None:
            report["error"] = "Trained model failed to load."
            return report

        try:
            probe_predictor = self.create_session_predictor()
            drowsy_res = probe_predictor.predict(
                {
                    "left_ear": 0.15,
                    "right_ear": 0.15,
                    "ear": 0.15,
                    "mar": 0.45,
                    "yaw": 2.0,
                    "pitch": 5.0,
                    "roll": 1.0,
                }
            )
            probe_predictor.smoothed_probabilities = None
            alert_res = probe_predictor.predict(
                {
                    "left_ear": 0.32,
                    "right_ear": 0.31,
                    "ear": 0.315,
                    "mar": 0.05,
                    "yaw": 0.0,
                    "pitch": 1.0,
                    "roll": 0.0,
                }
            )
            report["self_test_passed"] = bool(
                drowsy_res.get("is_available")
                and alert_res.get("is_available")
                and drowsy_res.get("predicted_label") == "Drowsy"
                and alert_res.get("predicted_label") == "Not Drowsy"
            )
            report["self_test_samples"] = {
                "drowsy_probe": drowsy_res.get("predicted_label"),
                "alert_probe": alert_res.get("predicted_label"),
            }
        except Exception as exc:
            report["error"] = str(exc)

        return report

    def detect_faces(self, frame_bgr: np.ndarray):
        with self.detector_lock:
            return self.face_detector.detect_faces(frame_bgr)

    def create_session_predictor(self, smoothing_alpha: float = 0.35) -> ModelPredictor:
        """
        Creates a lightweight per-session ModelPredictor sharing the startup-loaded
        model and metadata while keeping smoothed_probabilities isolated per user.
        """
        predictor = object.__new__(ModelPredictor)
        predictor.model_path = self.base_predictor.model_path
        predictor.metadata_path = self.base_predictor.metadata_path
        predictor.smoothing_alpha = smoothing_alpha
        predictor.model = self.base_predictor.model
        predictor.metadata = self.base_predictor.metadata
        predictor.is_loaded = self.base_predictor.is_loaded
        predictor.class_labels = list(self.base_predictor.class_labels)
        predictor.smoothed_probabilities = None
        return predictor


def _round_optional(value: Optional[float], digits: int = 3) -> Optional[float]:
    if value is None:
        return None
    return round(float(value), digits)


class MonitoringSession:
    """
    Isolated per-driver monitoring pipeline instance.
    """

    def __init__(
        self,
        session_id: str,
        shared_resources: SharedMLResources,
        audio_enabled: bool = True,
        window_seconds: float = TEMPORAL_WINDOW_SECONDS,
    ):
        self.session_id = session_id
        self.shared = shared_resources
        self.window_seconds = window_seconds
        self.lock = threading.Lock()
        self.created_at = time.time()
        self.last_active_monotonic = time.perf_counter()
        self.frame_count = 0
        self._frame_timestamps: deque[float] = deque(maxlen=25)

        self.face_tracker = FaceTracker()
        self.feature_extractor = FeatureExtractor()
        self.model_predictor = shared_resources.create_session_predictor()
        self.temporal_monitor = TemporalMonitor(window_seconds=window_seconds)
        self.warning_manager = WebWarningManager(
            enable_audio=audio_enabled,
            cooldown_seconds=WARNING_COOLDOWN_SECONDS,
        )

    def reset(self):
        with self.lock:
            self.face_tracker = FaceTracker()
            self.feature_extractor = FeatureExtractor()
            self.model_predictor.smoothed_probabilities = None
            self.temporal_monitor.reset()
            self.warning_manager = WebWarningManager(
                enable_audio=self.warning_manager.enable_audio,
                cooldown_seconds=WARNING_COOLDOWN_SECONDS,
            )
            self.frame_count = 0
            self._frame_timestamps.clear()
            self.last_active_monotonic = time.perf_counter()

    def set_audio_enabled(self, enabled: bool):
        with self.lock:
            self.warning_manager.set_audio_enabled(enabled)

    def process_frame(self, frame_bgr: np.ndarray, mirror: bool = False) -> Dict[str, Any]:
        if mirror:
            import cv2

            frame_bgr = cv2.flip(frame_bgr, 1)

        img_h, img_w = frame_bgr.shape[:2]
        detected_faces = self.shared.detect_faces(frame_bgr)

        with self.lock:
            now_mono = time.perf_counter()
            self.last_active_monotonic = now_mono
            self.frame_count += 1
            self._frame_timestamps.append(now_mono)

            if len(self._frame_timestamps) >= 2:
                elapsed = self._frame_timestamps[-1] - self._frame_timestamps[0]
                processing_fps = (
                    (len(self._frame_timestamps) - 1) / elapsed if elapsed > 0 else 0.0
                )
            else:
                processing_fps = 0.0

            tracked_results, primary_driver_id = self.face_tracker.update(detected_faces, now_mono)
            primary_driver_features = FeatureExtractor.get_empty_features()

            for face_data in tracked_results:
                face_id = face_data["face_id"]
                features = self.feature_extractor.extract_features(
                    face_data, img_w, img_h, now_mono
                )
                if face_id == primary_driver_id:
                    primary_driver_features = features

            ml_prediction = self.model_predictor.predict(primary_driver_features)
            temporal_metrics = self.temporal_monitor.update(
                primary_driver_features, ml_prediction, now_mono
            )
            warning_info = self.warning_manager.update(
                temporal_metrics, ml_prediction, now_mono
            )

            faces_payload = [
                {
                    "face_id": int(face["face_id"]),
                    "is_primary": face["face_id"] == primary_driver_id,
                    "bbox": [int(v) for v in face["bbox"][:4]],
                }
                for face in tracked_results
            ]

            features_payload = {
                "left_ear": _round_optional(primary_driver_features.get("left_ear"), 3),
                "right_ear": _round_optional(primary_driver_features.get("right_ear"), 3),
                "ear": _round_optional(primary_driver_features.get("ear"), 3),
                "mar": _round_optional(primary_driver_features.get("mar"), 3),
                "yaw": _round_optional(primary_driver_features.get("yaw"), 2),
                "pitch": _round_optional(primary_driver_features.get("pitch"), 2),
                "roll": _round_optional(primary_driver_features.get("roll"), 2),
                "left_eye_closed": int(primary_driver_features.get("left_eye_closed", 0)),
                "right_eye_closed": int(primary_driver_features.get("right_eye_closed", 0)),
                "both_eyes_closed": int(primary_driver_features.get("both_eyes_closed", 0)),
                "both_eyes_closed_duration": round(
                    float(primary_driver_features.get("both_eyes_closed_duration", 0.0)), 2
                ),
            }

            return {
                "session_id": self.session_id,
                "timestamp": time.time(),
                "frame_count": self.frame_count,
                "processing_fps": round(processing_fps, 1),
                "frame_size": {"width": int(img_w), "height": int(img_h)},
                "faces_detected": len(faces_payload),
                "primary_driver_id": int(primary_driver_id) if primary_driver_id is not None else None,
                "faces": faces_payload,
                "features": features_payload,
                "prediction": ml_prediction,
                "temporal": temporal_metrics,
                "warning": {
                    "state": warning_info["state"],
                    "reason": warning_info["reason"],
                    "audio_alert": bool(warning_info["audio_played"]),
                    "audio_enabled": bool(self.warning_manager.enable_audio),
                },
            }


class SessionManager:
    """
    Manages isolated MonitoringSession lifecycles keyed by session_id.
    """

    def __init__(self, shared_resources: SharedMLResources, ttl_seconds: float = 1800.0):
        self.shared = shared_resources
        self.ttl_seconds = ttl_seconds
        self._lock = threading.Lock()
        self._sessions: Dict[str, MonitoringSession] = {}

    def create_session(
        self,
        session_id: Optional[str] = None,
        audio_enabled: bool = True,
        window_seconds: float = TEMPORAL_WINDOW_SECONDS,
    ) -> MonitoringSession:
        self.cleanup_expired()
        sid = session_id or uuid.uuid4().hex
        with self._lock:
            session = MonitoringSession(
                session_id=sid,
                shared_resources=self.shared,
                audio_enabled=audio_enabled,
                window_seconds=window_seconds,
            )
            self._sessions[sid] = session
            return session

    def get_or_create_session(self, session_id: Optional[str]) -> MonitoringSession:
        self.cleanup_expired()
        if not session_id:
            return self.create_session()
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                session = MonitoringSession(
                    session_id=session_id,
                    shared_resources=self.shared,
                )
                self._sessions[session_id] = session
            return session

    def get_session(self, session_id: str) -> Optional[MonitoringSession]:
        with self._lock:
            return self._sessions.get(session_id)

    def delete_session(self, session_id: str) -> bool:
        with self._lock:
            return self._sessions.pop(session_id, None) is not None

    def cleanup_expired(self) -> int:
        now_mono = time.perf_counter()
        removed = 0
        with self._lock:
            expired = [
                sid
                for sid, sess in self._sessions.items()
                if (now_mono - sess.last_active_monotonic) > self.ttl_seconds
            ]
            for sid in expired:
                del self._sessions[sid]
                removed += 1
        return removed

    def active_session_count(self) -> int:
        with self._lock:
            return len(self._sessions)
