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

# Configurable Emergency High-Drowsiness Trigger & Sustained Recovery Policy (env-overridable)
EMERGENCY_DROWSY_PROB_THRESHOLD = float(os.getenv("EMERGENCY_DROWSY_PROB_THRESHOLD", "80.0"))
EMERGENCY_PERCLOS_THRESHOLD = float(os.getenv("EMERGENCY_PERCLOS_THRESHOLD", "45.0"))
EMERGENCY_EYE_CLOSE_SECONDS = float(os.getenv("EMERGENCY_EYE_CLOSE_SECONDS", "2.5"))
EMERGENCY_SUSTAINED_SECONDS = float(os.getenv("EMERGENCY_SUSTAINED_SECONDS", "2.5"))
EMERGENCY_WARNING_ESCALATION_SECONDS = float(os.getenv("EMERGENCY_WARNING_ESCALATION_SECONDS", "5.0"))
EMERGENCY_MIN_OBSERVATIONS = int(os.getenv("EMERGENCY_MIN_OBSERVATIONS", "5"))
EMERGENCY_ACK_COOLDOWN_SECONDS = float(os.getenv("EMERGENCY_ACK_COOLDOWN_SECONDS", "15.0"))
EMERGENCY_RECOVERY_SECONDS = float(os.getenv("EMERGENCY_RECOVERY_SECONDS", "12.0"))
RECOVERY_DROWSY_PROB_THRESHOLD = float(os.getenv("RECOVERY_DROWSY_PROB_THRESHOLD", "45.0"))
RECOVERY_PERCLOS_THRESHOLD = float(os.getenv("RECOVERY_PERCLOS_THRESHOLD", "20.0"))
RECOVERY_MAX_EYE_CLOSE_SECONDS = float(os.getenv("RECOVERY_MAX_EYE_CLOSE_SECONDS", "0.25"))
RECOVERY_MAX_HEAD_DEV_SECONDS = float(os.getenv("RECOVERY_MAX_HEAD_DEV_SECONDS", "1.0"))


def get_default_emergency_policy() -> Dict[str, Any]:
    return {
        "drowsy_prob_threshold": EMERGENCY_DROWSY_PROB_THRESHOLD,
        "perclos_threshold": EMERGENCY_PERCLOS_THRESHOLD,
        "eye_close_seconds": EMERGENCY_EYE_CLOSE_SECONDS,
        "sustained_seconds": EMERGENCY_SUSTAINED_SECONDS,
        "warning_escalation_seconds": EMERGENCY_WARNING_ESCALATION_SECONDS,
        "min_observations": EMERGENCY_MIN_OBSERVATIONS,
        "ack_cooldown_seconds": EMERGENCY_ACK_COOLDOWN_SECONDS,
        "recovery_seconds": EMERGENCY_RECOVERY_SECONDS,
        "recovery_drowsy_prob_threshold": RECOVERY_DROWSY_PROB_THRESHOLD,
        "recovery_perclos_threshold": RECOVERY_PERCLOS_THRESHOLD,
        "recovery_max_eye_close_seconds": RECOVERY_MAX_EYE_CLOSE_SECONDS,
        "recovery_max_head_dev_seconds": RECOVERY_MAX_HEAD_DEV_SECONDS,
    }


class WebWarningManager(WarningManager):
    """
    Reuses WarningManager thresholds and cooldown logic for web sessions without
    invoking desktop winsound.Beep on the server; clients play audio alerts via Web Audio.
    Extends WarningManager with sustained high-drowsiness emergency severity and
    acknowledgement cooldown tracking without altering ML predictions or PERCLOS.
    """

    def __init__(
        self,
        enable_audio: bool = True,
        cooldown_seconds: float = WARNING_COOLDOWN_SECONDS,
        emergency_policy: Optional[Dict[str, Any]] = None,
    ):
        super().__init__(enable_audio=enable_audio, cooldown_seconds=cooldown_seconds)
        self.policy = {**get_default_emergency_policy(), **(emergency_policy or {})}
        self._high_drowsy_since_mono: Optional[float] = None
        self._high_perclos_since_mono: Optional[float] = None
        self._warning_since_mono: Optional[float] = None
        self._recovery_started_mono: Optional[float] = None

        self.severity: str = "UNAVAILABLE"
        self.emergency_active: bool = False
        self.emergency_reason: Optional[str] = None
        self.emergency_started_mono: Optional[float] = None
        self.emergency_started_at: Optional[float] = None
        self.emergency_duration_seconds: float = 0.0
        self.sustained_drowsy_seconds: float = 0.0
        self.recovery_in_progress: bool = False
        self.recovery_elapsed_seconds: float = 0.0
        self.recovery_remaining_seconds: float = 0.0
        self.acknowledged_until_mono: Optional[float] = None
        self.acknowledged_at: Optional[float] = None
        self.ack_cooldown_remaining_seconds: float = 0.0
        self.emergency_alarm_active: bool = False

    def _play_alert_sound_async(self, frequency=1200, duration=350):
        return

    def _clear_emergency_tracking(self):
        self._high_drowsy_since_mono = None
        self._high_perclos_since_mono = None
        self._warning_since_mono = None
        self._recovery_started_mono = None
        self.emergency_active = False
        self.emergency_reason = None
        self.emergency_started_mono = None
        self.emergency_started_at = None
        self.emergency_duration_seconds = 0.0
        self.sustained_drowsy_seconds = 0.0
        self.recovery_in_progress = False
        self.recovery_elapsed_seconds = 0.0
        self.recovery_remaining_seconds = 0.0
        self.acknowledged_until_mono = None
        self.acknowledged_at = None
        self.ack_cooldown_remaining_seconds = 0.0
        self.emergency_alarm_active = False

    def update(self, temporal_metrics, ml_prediction, current_timestamp=None):
        if current_timestamp is None:
            current_timestamp = time.perf_counter()

        is_valid = bool(temporal_metrics and temporal_metrics.get("is_valid", False))
        ml_available = bool(ml_prediction and ml_prediction.get("is_available", False))
        raw_probs = ml_prediction.get("probabilities", {}) if ml_prediction else {}
        smoothed_prob_raw = temporal_metrics.get("smoothed_prob_drowsy") if temporal_metrics else None
        perclos_raw = temporal_metrics.get("perclos") if temporal_metrics else None

        if not is_valid or not ml_available or smoothed_prob_raw is None or "Drowsy" not in raw_probs:
            self._clear_emergency_tracking()
            self.current_state = "UNAVAILABLE"
            self.reason = "Observation Unavailable"
            self.severity = "UNAVAILABLE"
            return {
                "state": self.current_state,
                "reason": self.reason,
                "audio_played": False,
                "severity": self.severity,
                "emergency_active": False,
                "emergency_reason": None,
                "emergency_started_at": None,
                "emergency_duration_seconds": 0.0,
                "sustained_drowsy_seconds": 0.0,
                "recovery_in_progress": False,
                "recovery_elapsed_seconds": 0.0,
                "recovery_required_seconds": float(self.policy["recovery_seconds"]),
                "recovery_remaining_seconds": 0.0,
                "acknowledged": False,
                "acknowledged_at": None,
                "ack_cooldown_seconds": float(self.policy["ack_cooldown_seconds"]),
                "ack_cooldown_remaining_seconds": 0.0,
                "emergency_alarm_active": False,
            }

        base = super().update(temporal_metrics, ml_prediction, current_timestamp)

        smoothed_prob_drowsy = float(smoothed_prob_raw)
        perclos = float(perclos_raw) if perclos_raw is not None else 0.0
        eye_close_dur = float(temporal_metrics.get("current_close_duration") or 0.0)
        head_dev_dur = float(temporal_metrics.get("head_deviation_duration") or 0.0)
        obs_count = int(temporal_metrics.get("observation_count") or 0)
        predicted_label = ml_prediction.get("predicted_label")
        smoothed_state = temporal_metrics.get("smoothed_state")

        min_obs = int(self.policy["min_observations"])
        drowsy_thresh = float(self.policy["drowsy_prob_threshold"])
        perclos_thresh = float(self.policy["perclos_threshold"])
        eye_close_thresh = float(self.policy["eye_close_seconds"])
        sustained_req = float(self.policy["sustained_seconds"])
        escalation_req = float(self.policy["warning_escalation_seconds"])
        ack_cooldown = float(self.policy["ack_cooldown_seconds"])
        recovery_req = max(0.0, float(self.policy["recovery_seconds"]))
        rec_drowsy_max = float(self.policy["recovery_drowsy_prob_threshold"])
        rec_perclos_max = float(self.policy["recovery_perclos_threshold"])
        rec_eye_close_max = float(self.policy["recovery_max_eye_close_seconds"])
        rec_head_dev_max = float(self.policy["recovery_max_head_dev_seconds"])

        # 1. Track sustained high drowsiness (Random Forest Drowsy + smoothed prob >= threshold)
        if predicted_label == "Drowsy" and smoothed_prob_drowsy >= drowsy_thresh:
            if self._high_drowsy_since_mono is None:
                self._high_drowsy_since_mono = current_timestamp
            sustained_drowsy_s = current_timestamp - self._high_drowsy_since_mono
        else:
            self._high_drowsy_since_mono = None
            sustained_drowsy_s = 0.0

        # 2. Track sustained high PERCLOS while WarningManager is already in WARNING
        if base["state"] == "WARNING" and perclos >= perclos_thresh:
            if self._high_perclos_since_mono is None:
                self._high_perclos_since_mono = current_timestamp
            sustained_perclos_s = current_timestamp - self._high_perclos_since_mono
        else:
            self._high_perclos_since_mono = None
            sustained_perclos_s = 0.0

        # 3. Track persistent WARNING state duration for escalation
        if base["state"] == "WARNING":
            if self._warning_since_mono is None:
                self._warning_since_mono = current_timestamp
            sustained_warning_s = current_timestamp - self._warning_since_mono
        else:
            self._warning_since_mono = None
            sustained_warning_s = 0.0

        # Evaluate validated critical trigger conditions (prevents single-frame spike false alarms)
        triggered_reason: Optional[str] = None
        if eye_close_dur >= eye_close_thresh:
            triggered_reason = f"Critical Sustained Eye Closure ({eye_close_dur:.1f}s)"
        elif obs_count >= min_obs and sustained_drowsy_s >= sustained_req:
            triggered_reason = (
                f"Sustained High Drowsiness ({smoothed_prob_drowsy:.1f}% for {sustained_drowsy_s:.1f}s)"
            )
        elif obs_count >= min_obs and sustained_perclos_s >= sustained_req:
            triggered_reason = (
                f"Sustained Critical PERCLOS ({perclos:.1f}% for {sustained_perclos_s:.1f}s)"
            )
        elif obs_count >= min_obs and sustained_warning_s >= escalation_req:
            triggered_reason = f"Persistent High Fatigue Warning ({sustained_warning_s:.1f}s)"

        # Sustained recovery requires ALL drowsiness/temporal/classification gates to be genuinely alert
        recovery_eligible = (
            triggered_reason is None
            and is_valid
            and ml_available
            and predicted_label == "Not Drowsy"
            and (smoothed_state is None or smoothed_state == "Not Drowsy")
            and obs_count >= min_obs
            and base["state"] == "NORMAL"
            and smoothed_prob_drowsy < rec_drowsy_max
            and perclos < rec_perclos_max
            and eye_close_dur <= rec_eye_close_max
            and head_dev_dur <= rec_head_dev_max
        )

        if triggered_reason is not None:
            # Critical drowsiness detected: latch warning & reset any partial recovery window
            if not self.emergency_active:
                self.emergency_active = True
                self.emergency_started_mono = current_timestamp
                self.emergency_started_at = time.time()
            self.emergency_reason = triggered_reason
            self._recovery_started_mono = None
            self.recovery_in_progress = False
            self.recovery_elapsed_seconds = 0.0
            self.recovery_remaining_seconds = 0.0
        elif self.emergency_active:
            # Critical warning stays latched until sustained alert recovery completes
            if not self.emergency_reason:
                self.emergency_reason = base["reason"]

            if recovery_eligible:
                if self._recovery_started_mono is None:
                    self._recovery_started_mono = current_timestamp
                recovery_elapsed = max(0.0, current_timestamp - self._recovery_started_mono)
                if recovery_elapsed >= recovery_req:
                    # Genuine sustained recovery achieved -> clear latched critical warning
                    self._clear_emergency_tracking()
                else:
                    self.recovery_in_progress = True
                    self.recovery_elapsed_seconds = round(recovery_elapsed, 2)
                    self.recovery_remaining_seconds = round(
                        max(0.0, recovery_req - recovery_elapsed), 1
                    )
            else:
                # Any drowsiness, advisory/warning metric, eye closure, or ML drowsy frame resets timer
                self._recovery_started_mono = None
                self.recovery_in_progress = False
                self.recovery_elapsed_seconds = 0.0
                self.recovery_remaining_seconds = 0.0

        self.sustained_drowsy_seconds = round(sustained_drowsy_s, 2)

        if self.emergency_active and self.emergency_started_mono is not None:
            self.emergency_duration_seconds = round(
                max(0.0, current_timestamp - self.emergency_started_mono), 2
            )
            # Latch WarningManager state to WARNING / CRITICAL so transient Not Drowsy frames never report NORMAL
            self.current_state = "WARNING"
            self.reason = self.emergency_reason or base["reason"]
            effective_state = "WARNING"
            effective_reason = self.reason
            self.severity = "CRITICAL"
            if (
                self.acknowledged_until_mono is not None
                and current_timestamp < self.acknowledged_until_mono
            ):
                acknowledged = True
                self.ack_cooldown_remaining_seconds = round(
                    max(0.0, self.acknowledged_until_mono - current_timestamp), 1
                )
            else:
                self.acknowledged_until_mono = None
                self.ack_cooldown_remaining_seconds = 0.0
                acknowledged = False

            self.emergency_alarm_active = bool(self.enable_audio and not acknowledged)
        else:
            effective_state = base["state"]
            effective_reason = base["reason"]
            self.severity = base["state"]
            acknowledged = False
            self.ack_cooldown_remaining_seconds = 0.0
            self.recovery_in_progress = False
            self.recovery_elapsed_seconds = 0.0
            self.recovery_remaining_seconds = 0.0
            self.emergency_alarm_active = False

        return {
            **base,
            "state": effective_state,
            "reason": effective_reason,
            "severity": self.severity,
            "emergency_active": self.emergency_active,
            "emergency_reason": self.emergency_reason,
            "emergency_started_at": self.emergency_started_at,
            "emergency_duration_seconds": self.emergency_duration_seconds,
            "sustained_drowsy_seconds": self.sustained_drowsy_seconds,
            "recovery_in_progress": self.recovery_in_progress,
            "recovery_elapsed_seconds": self.recovery_elapsed_seconds,
            "recovery_required_seconds": recovery_req,
            "recovery_remaining_seconds": self.recovery_remaining_seconds,
            "acknowledged": acknowledged,
            "acknowledged_at": self.acknowledged_at if acknowledged else None,
            "ack_cooldown_seconds": ack_cooldown,
            "ack_cooldown_remaining_seconds": self.ack_cooldown_remaining_seconds,
            "emergency_alarm_active": self.emergency_alarm_active,
        }

    def acknowledge(self, current_timestamp: Optional[float] = None) -> Dict[str, Any]:
        """
        Silences the current emergency alarm for ack_cooldown_seconds without altering
        the ML prediction, PERCLOS, or clearing an active critical warning state.
        """
        if current_timestamp is None:
            current_timestamp = time.perf_counter()

        ack_cooldown = float(self.policy["ack_cooldown_seconds"])
        if not self.emergency_active:
            return {
                "acknowledged": False,
                "acknowledged_at": None,
                "ack_cooldown_seconds": ack_cooldown,
                "ack_cooldown_remaining_seconds": 0.0,
                "warning_state": self.current_state,
                "severity": self.severity,
                "emergency_active": False,
                "emergency_alarm_active": False,
            }

        self.acknowledged_until_mono = current_timestamp + ack_cooldown
        self.acknowledged_at = time.time()
        self.ack_cooldown_remaining_seconds = round(ack_cooldown, 1)
        self.emergency_alarm_active = False

        return {
            "acknowledged": True,
            "acknowledged_at": self.acknowledged_at,
            "ack_cooldown_seconds": ack_cooldown,
            "ack_cooldown_remaining_seconds": self.ack_cooldown_remaining_seconds,
            "warning_state": self.current_state,
            "severity": self.severity,
            "emergency_active": self.emergency_active,
            "emergency_reason": self.emergency_reason,
            "emergency_started_at": self.emergency_started_at,
            "emergency_alarm_active": False,
        }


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
            if self.warning_manager.emergency_active:
                ack_until = self.warning_manager.acknowledged_until_mono
                still_acked = ack_until is not None and time.perf_counter() < ack_until
                if not still_acked:
                    self.warning_manager.acknowledged_until_mono = None
                self.warning_manager.emergency_alarm_active = bool(enabled and not still_acked)

    def acknowledge_alarm(self) -> Dict[str, Any]:
        with self.lock:
            result = self.warning_manager.acknowledge(time.perf_counter())
            return {
                "session_id": self.session_id,
                **result,
            }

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
                    "severity": warning_info["severity"],
                    "reason": warning_info["reason"],
                    "audio_alert": bool(warning_info["audio_played"]),
                    "audio_enabled": bool(self.warning_manager.enable_audio),
                    "emergency_active": bool(warning_info["emergency_active"]),
                    "emergency_reason": warning_info["emergency_reason"],
                    "emergency_started_at": warning_info["emergency_started_at"],
                    "emergency_duration_seconds": warning_info["emergency_duration_seconds"],
                    "sustained_drowsy_seconds": warning_info["sustained_drowsy_seconds"],
                    "recovery_in_progress": bool(warning_info["recovery_in_progress"]),
                    "recovery_elapsed_seconds": warning_info["recovery_elapsed_seconds"],
                    "recovery_required_seconds": warning_info["recovery_required_seconds"],
                    "recovery_remaining_seconds": warning_info["recovery_remaining_seconds"],
                    "acknowledged": bool(warning_info["acknowledged"]),
                    "acknowledged_at": warning_info["acknowledged_at"],
                    "ack_cooldown_seconds": warning_info["ack_cooldown_seconds"],
                    "ack_cooldown_remaining_seconds": warning_info["ack_cooldown_remaining_seconds"],
                    "emergency_alarm_active": bool(warning_info["emergency_alarm_active"]),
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
