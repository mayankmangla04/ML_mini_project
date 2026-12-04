"""
backend/test_emergency_warning.py
==================================
Tests for High Drowsiness Emergency Alarm & Immediate Stop Warning:
- Normal state: no emergency alarm
- Single noisy drowsy prediction spike: rejected (no emergency)
- Advisory state: advisory notification only
- Sustained high drowsiness: critical severity + emergency alarm
- Critical warning persistence & recovery clearing
- Alarm acknowledgement: silences alarm without altering prediction, warning state, or PERCLOS
- Alarm reactivation after acknowledgement cooldown expires under continued fatigue
- Audio disabled: visual warning active, emergency_alarm_active False
- Monitoring stopped (session delete)
- Per-session isolation
- Missing probability / unavailable prediction handling
"""

from __future__ import annotations

import copy
from fastapi.testclient import TestClient

from backend.app import app
from backend.session_manager import WebWarningManager
from src.temporal_monitor import TemporalMonitor


ALERT_FEATURES = {
    "left_ear": 0.32,
    "right_ear": 0.31,
    "ear": 0.315,
    "mar": 0.05,
    "yaw": 0.0,
    "pitch": 1.0,
    "roll": 0.0,
}

DROWSY_FEATURES = {
    "left_ear": 0.14,
    "right_ear": 0.14,
    "ear": 0.14,
    "mar": 0.62,
    "yaw": 3.0,
    "pitch": 8.0,
    "roll": 1.0,
}


def run_tests():
    with TestClient(app) as client:
        # Create two isolated sessions
        s1 = client.post("/api/monitor/session", json={"audio_enabled": True}).json()["session_id"]
        s2 = client.post("/api/monitor/session", json={"audio_enabled": True}).json()["session_id"]
        assert s1 != s2

        manager = app.state.session_manager
        sess1 = manager.get_session(s1)
        sess2 = manager.get_session(s2)
        assert sess1 is not None and sess2 is not None

        # Use deterministic short ack cooldown for testing re-alerting cleanly
        sess1.warning_manager.policy["ack_cooldown_seconds"] = 3.0

        t = 1000.0

        # 1. Normal driver state -> NORMAL, no emergency alarm
        for _ in range(6):
            t += 0.5
            pred = sess1.model_predictor.predict(ALERT_FEATURES)
            assert pred["is_available"] is True and pred["predicted_label"] == "Not Drowsy"
            tmet = sess1.temporal_monitor.update(ALERT_FEATURES, pred, t)
            warn = sess1.warning_manager.update(tmet, pred, t)
            assert warn["state"] == "NORMAL"
            assert warn["severity"] == "NORMAL"
            assert warn["emergency_active"] is False
            assert warn["emergency_alarm_active"] is False

        # 2. Single noisy drowsy prediction -> MUST NOT trigger emergency
        t += 0.2
        noisy_pred = sess1.model_predictor.predict(DROWSY_FEATURES)
        noisy_tmet = sess1.temporal_monitor.update(DROWSY_FEATURES, noisy_pred, t)
        noisy_warn = sess1.warning_manager.update(noisy_tmet, noisy_pred, t)
        assert noisy_warn["emergency_active"] is False
        assert noisy_warn["severity"] != "CRITICAL"

        # Return to normal immediately after single spike
        for _ in range(4):
            t += 0.5
            pred = sess1.model_predictor.predict(ALERT_FEATURES)
            tmet = sess1.temporal_monitor.update(ALERT_FEATURES, pred, t)
            warn = sess1.warning_manager.update(tmet, pred, t)
        assert warn["state"] == "NORMAL"
        assert warn["emergency_active"] is False

        # 3. Advisory state -> ADVISORY notification only (no emergency alarm, no audio)
        advisory_wm = WebWarningManager(enable_audio=True)
        adv_temporal = {
            "is_valid": True,
            "perclos": 25.0,
            "current_close_duration": 0.4,
            "smoothed_prob_drowsy": 52.0,
            "observation_count": 10,
        }
        adv_pred = {
            "is_available": True,
            "predicted_label": "Drowsy",
            "probabilities": {"Drowsy": 52.0, "Not Drowsy": 48.0},
        }
        adv_warn = advisory_wm.update(adv_temporal, adv_pred, t + 1.0)
        assert adv_warn["state"] == "ADVISORY"
        assert adv_warn["severity"] == "ADVISORY"
        assert adv_warn["audio_played"] is False
        assert adv_warn["emergency_active"] is False
        assert adv_warn["emergency_alarm_active"] is False

        # 4. Sustained high drowsiness via genuine Random Forest + TemporalMonitor -> CRITICAL
        critical_warn = None
        for _ in range(10):
            t += 0.6
            pred = sess1.model_predictor.predict(DROWSY_FEATURES)
            tmet = sess1.temporal_monitor.update(DROWSY_FEATURES, pred, t)
            critical_warn = sess1.warning_manager.update(tmet, pred, t)

        assert critical_warn is not None
        assert critical_warn["state"] == "WARNING"
        assert critical_warn["severity"] == "CRITICAL"
        assert critical_warn["emergency_active"] is True
        assert critical_warn["emergency_alarm_active"] is True
        assert critical_warn["emergency_started_at"] is not None
        assert tmet["perclos"] > 0.0

        # Snapshot pre-ack ML/PERCLOS state to verify acknowledgement does not mutate them
        perclos_before_ack = sess1.temporal_monitor.get_metrics(t, is_valid=True)["perclos"]
        obs_before_ack = len(sess1.temporal_monitor.observations)
        smoothed_before_ack = copy.deepcopy(sess1.model_predictor.smoothed_probabilities)

        # 5. Session isolation: Session 2 must remain clean/untriggered
        t2 = 2000.0
        p2 = sess2.model_predictor.predict(ALERT_FEATURES)
        tm2 = sess2.temporal_monitor.update(ALERT_FEATURES, p2, t2)
        w2 = sess2.warning_manager.update(tm2, p2, t2)
        assert w2["state"] == "NORMAL"
        assert w2["severity"] == "NORMAL"
        assert w2["emergency_active"] is False
        assert sess2.warning_manager.acknowledged_at is None

        # 6. Acknowledge alarm via HTTP endpoint -> silences alarm ONLY
        ack_resp = client.post(f"/api/monitor/session/{s1}/acknowledge")
        assert ack_resp.status_code == 200, ack_resp.text
        ack_data = ack_resp.json()
        assert ack_data["acknowledged"] is True
        assert ack_data["emergency_active"] is True
        assert ack_data["emergency_alarm_active"] is False
        assert ack_data["warning_state"] == "WARNING"
        assert ack_data["severity"] == "CRITICAL"

        # Verify acknowledgement did NOT alter ML prediction, PERCLOS, or warning state
        assert sess1.model_predictor.smoothed_probabilities == smoothed_before_ack
        assert len(sess1.temporal_monitor.observations) == obs_before_ack
        assert sess1.temporal_monitor.get_metrics(t, is_valid=True)["perclos"] == perclos_before_ack
        assert sess1.warning_manager.emergency_active is True

        # During cooldown while critical condition persists: visual emergency stays active, alarm silenced
        # Use perf_counter-aligned timestamp slightly after acknowledge() ran
        ack_until = sess1.warning_manager.acknowledged_until_mono
        assert ack_until is not None
        during_ack = sess1.warning_manager.update(tmet, pred, ack_until - 1.5)
        assert during_ack["severity"] == "CRITICAL"
        assert during_ack["emergency_active"] is True
        assert during_ack["acknowledged"] is True
        assert during_ack["emergency_alarm_active"] is False

        # 7. Alarm reactivation after acknowledgement cooldown expires while critical persists
        after_ack = sess1.warning_manager.update(tmet, pred, ack_until + 0.5)
        assert after_ack["severity"] == "CRITICAL"
        assert after_ack["emergency_active"] is True
        assert after_ack["acknowledged"] is False
        assert after_ack["emergency_alarm_active"] is True

        # 8. Audio disabled -> visual warning persists, emergency_alarm_active False
        patch_off = client.patch(f"/api/monitor/session/{s1}", json={"audio_enabled": False})
        assert patch_off.status_code == 200
        muted_warn = sess1.warning_manager.update(tmet, pred, ack_until + 1.0)
        assert muted_warn["emergency_active"] is True
        assert muted_warn["severity"] == "CRITICAL"
        assert muted_warn["emergency_alarm_active"] is False

        # 9. Driver recovers to NORMAL -> critical emergency condition clears properly
        rec_t = ack_until + 1.5
        rec_warn = None
        for _ in range(8):
            rec_t += 0.5
            rec_pred = sess1.model_predictor.predict(ALERT_FEATURES)
            rec_tmet = sess1.temporal_monitor.update(ALERT_FEATURES, rec_pred, rec_t)
            rec_warn = sess1.warning_manager.update(rec_tmet, rec_pred, rec_t)
        assert rec_warn is not None
        assert rec_warn["state"] != "WARNING"
        assert rec_warn["severity"] != "CRITICAL"
        assert rec_warn["emergency_active"] is False
        assert rec_warn["emergency_alarm_active"] is False

        # 10. Missing probability / unavailable prediction -> emergency clears, UNAVAILABLE, no invented numbers
        unavailable_tm = TemporalMonitor()
        missing_tmet = unavailable_tm.update(None, {"is_available": False, "probabilities": {}}, rec_t + 1.0)
        missing_warn = sess1.warning_manager.update(missing_tmet, {"is_available": False, "probabilities": {}}, rec_t + 1.0)
        assert missing_warn["state"] == "UNAVAILABLE"
        assert missing_warn["severity"] == "UNAVAILABLE"
        assert missing_warn["emergency_active"] is False
        assert missing_warn["emergency_alarm_active"] is False

        # Also test missing "Drowsy" probability key even if is_valid is passed
        missing_prob_warn = sess1.warning_manager.update(
            {"is_valid": True, "perclos": 50.0, "smoothed_prob_drowsy": None},
            {"is_available": True, "predicted_label": "Drowsy", "probabilities": {}},
            rec_t + 2.0,
        )
        assert missing_prob_warn["emergency_active"] is False
        assert missing_prob_warn["emergency_alarm_active"] is False

        # 11. Monitoring stopped (session deletion) cleans up session completely
        assert client.delete(f"/api/monitor/session/{s1}").status_code == 200
        assert client.post(f"/api/monitor/session/{s1}/acknowledge").status_code == 404
        assert client.delete(f"/api/monitor/session/{s2}").status_code == 200

    print("ALL EMERGENCY WARNING TESTS PASSED")


if __name__ == "__main__":
    run_tests()
