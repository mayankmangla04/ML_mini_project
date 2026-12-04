"""
backend/test_emergency_warning.py
==================================
Tests for Persistent High-Drowsiness Emergency Alarm, Hysteresis, & Sustained Recovery:
1. Normal state: no emergency alarm
2. Single noisy drowsy prediction spike: rejected (no emergency)
3. Advisory state: advisory notification only
4. Sustained high drowsiness via Random Forest + TemporalMonitor: latches WARNING/CRITICAL + active siren
5. Session isolation between concurrent sessions
6. Single alert frame & short alert burst (< recovery_seconds): MUST NOT stop siren or clear WARNING
7. Drowsiness returning mid-recovery: MUST reset recovery timer cleanly
8. Acknowledge alarm: silences audio ONLY (state remains WARNING/CRITICAL, ML/PERCLOS unchanged)
9. Persistent critical drowsiness re-alerts after acknowledgement cooldown expires
10. Audio disabled toggle: visual warning active, emergency_alarm_active False
11. Sustained alert recovery >= recovery_seconds: clears latched WARNING & stops siren cleanly
12. Unavailable face/prediction & session reset/stop cleanup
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

        # Deterministic policy settings for reproducible test timing
        sess1.warning_manager.policy["ack_cooldown_seconds"] = 3.0
        assert sess1.warning_manager.policy["recovery_seconds"] >= 10.0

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

        for _ in range(5):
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

        # 4. Sustained high drowsiness via genuine Random Forest + TemporalMonitor -> CRITICAL LATCHED
        # Clear rolling baseline first so PERCLOS reflects a fresh acute episode
        sess1.temporal_monitor.reset()
        critical_warn = None
        for _ in range(10):
            t += 0.35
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

        # 6. Single alert frame after critical MUST NOT stop siren or switch to NORMAL
        t += 0.25
        one_alert_pred = sess1.model_predictor.predict(ALERT_FEATURES)
        one_alert_tmet = sess1.temporal_monitor.update(ALERT_FEATURES, one_alert_pred, t)
        one_alert_warn = sess1.warning_manager.update(one_alert_tmet, one_alert_pred, t)
        assert one_alert_warn["state"] == "WARNING", f"Transient alert leaked state: {one_alert_warn}"
        assert one_alert_warn["severity"] == "CRITICAL"
        assert one_alert_warn["emergency_active"] is True
        assert one_alert_warn["emergency_alarm_active"] is True

        # Short alert burst (< 12s recovery requirement, even after EMA prob drops low) MUST keep latched WARNING + siren!
        short_warn = None
        for _ in range(18):  # 18 * 0.25s = 4.5s alert window (well under 12s)
            t += 0.25
            p = sess1.model_predictor.predict(ALERT_FEATURES)
            tm = sess1.temporal_monitor.update(ALERT_FEATURES, p, t)
            short_warn = sess1.warning_manager.update(tm, p, t)
        assert short_warn is not None
        assert short_warn["state"] == "WARNING"
        assert short_warn["severity"] == "CRITICAL"
        assert short_warn["emergency_active"] is True
        assert short_warn["emergency_alarm_active"] is True

        # 7. Wait until recovery begins (~PERCLOS < 20%), then inject drowsy frame -> resets recovery timer
        # Continue alert frames until recovery_in_progress turns True (~3-4s more)
        rec_started_warn = None
        for _ in range(40):
            t += 0.2
            p = sess1.model_predictor.predict(ALERT_FEATURES)
            tm = sess1.temporal_monitor.update(ALERT_FEATURES, p, t)
            w = sess1.warning_manager.update(tm, p, t)
            if w["recovery_in_progress"] and w["recovery_elapsed_seconds"] >= 1.0:
                rec_started_warn = w
                break
        assert rec_started_warn is not None and rec_started_warn["recovery_in_progress"] is True
        assert rec_started_warn["emergency_active"] is True
        assert rec_started_warn["state"] == "WARNING"

        # Inject drowsiness regression during recovery -> recovery timer resets to 0.0!
        for _ in range(3):
            t += 0.2
            dp = sess1.model_predictor.predict(DROWSY_FEATURES)
            dtm = sess1.temporal_monitor.update(DROWSY_FEATURES, dp, t)
            reg_warn = sess1.warning_manager.update(dtm, dp, t)
        assert reg_warn["recovery_in_progress"] is False
        assert reg_warn["recovery_elapsed_seconds"] == 0.0
        assert reg_warn["emergency_active"] is True
        assert reg_warn["emergency_alarm_active"] is True
        assert reg_warn["state"] == "WARNING"

        # 8. Acknowledge alarm via HTTP endpoint -> silences alarm ONLY (state stays WARNING/CRITICAL)
        perclos_before_ack = sess1.temporal_monitor.get_metrics(t, is_valid=True)["perclos"]
        obs_before_ack = len(sess1.temporal_monitor.observations)
        smoothed_before_ack = copy.deepcopy(sess1.model_predictor.smoothed_probabilities)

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

        # Re-drive critical features before ack expires and test reactivation after ack cooldown
        ack_until = sess1.warning_manager.acknowledged_until_mono
        assert ack_until is not None
        dp_c = sess1.model_predictor.predict(DROWSY_FEATURES)
        dtm_c = sess1.temporal_monitor.update(DROWSY_FEATURES, dp_c, ack_until - 1.5)
        during_ack = sess1.warning_manager.update(dtm_c, dp_c, ack_until - 1.5)
        assert during_ack["severity"] == "CRITICAL"
        assert during_ack["state"] == "WARNING"
        assert during_ack["emergency_active"] is True
        assert during_ack["acknowledged"] is True
        assert during_ack["emergency_alarm_active"] is False

        # 9. Persistent critical drowsiness re-alerts once ack cooldown expires
        dp_after = sess1.model_predictor.predict(DROWSY_FEATURES)
        dtm_after = sess1.temporal_monitor.update(DROWSY_FEATURES, dp_after, ack_until + 0.5)
        after_ack = sess1.warning_manager.update(dtm_after, dp_after, ack_until + 0.5)
        assert after_ack["severity"] == "CRITICAL"
        assert after_ack["state"] == "WARNING"
        assert after_ack["emergency_active"] is True
        assert after_ack["acknowledged"] is False
        assert after_ack["emergency_alarm_active"] is True

        # 10. Audio disabled -> visual warning persists, emergency_alarm_active False
        patch_off = client.patch(f"/api/monitor/session/{s1}", json={"audio_enabled": False})
        assert patch_off.status_code == 200
        muted_warn = sess1.warning_manager.update(dtm_after, dp_after, ack_until + 1.0)
        assert muted_warn["emergency_active"] is True
        assert muted_warn["state"] == "WARNING"
        assert muted_warn["severity"] == "CRITICAL"
        assert muted_warn["emergency_alarm_active"] is False

        # Re-enable audio to verify sustained recovery stops siren properly
        assert client.patch(f"/api/monitor/session/{s1}", json={"audio_enabled": True}).status_code == 200

        # 11. Sustained alert recovery across full >= 12.0s window clears WARNING & stops siren cleanly
        rec_t = ack_until + 1.5
        rec_warn = None
        for _ in range(95):  # 95 * 0.25s = 23.75s sustained open eyes -> drops PERCLOS < 20% and holds 12s+
            rec_t += 0.25
            rec_pred = sess1.model_predictor.predict(ALERT_FEATURES)
            rec_tmet = sess1.temporal_monitor.update(ALERT_FEATURES, rec_pred, rec_t)
            rec_warn = sess1.warning_manager.update(rec_tmet, rec_pred, rec_t)
        assert rec_warn is not None
        assert rec_warn["state"] == "NORMAL", f"Expected full recovery to NORMAL, got {rec_warn}"
        assert rec_warn["severity"] == "NORMAL"
        assert rec_warn["emergency_active"] is False
        assert rec_warn["emergency_alarm_active"] is False

        # 12. Session reset clears any latched emergency immediately
        for _ in range(10):
            rec_t += 0.35
            dp = sess1.model_predictor.predict(DROWSY_FEATURES)
            dtm = sess1.temporal_monitor.update(DROWSY_FEATURES, dp, rec_t)
            sess1.warning_manager.update(dtm, dp, rec_t)
        assert sess1.warning_manager.emergency_active is True
        assert client.post(f"/api/monitor/session/{s1}/reset").status_code == 200
        assert sess1.warning_manager.emergency_active is False
        assert sess1.warning_manager.emergency_alarm_active is False
        assert sess1.warning_manager.current_state == "NORMAL"

        # 13. Missing probability / unavailable prediction -> emergency clears, UNAVAILABLE, no invented numbers
        unavailable_tm = TemporalMonitor()
        missing_tmet = unavailable_tm.update(None, {"is_available": False, "probabilities": {}}, rec_t + 1.0)
        missing_warn = sess1.warning_manager.update(missing_tmet, {"is_available": False, "probabilities": {}}, rec_t + 1.0)
        assert missing_warn["state"] == "UNAVAILABLE"
        assert missing_warn["severity"] == "UNAVAILABLE"
        assert missing_warn["emergency_active"] is False
        assert missing_warn["emergency_alarm_active"] is False

        missing_prob_warn = sess1.warning_manager.update(
            {"is_valid": True, "perclos": 50.0, "smoothed_prob_drowsy": None},
            {"is_available": True, "predicted_label": "Drowsy", "probabilities": {}},
            rec_t + 2.0,
        )
        assert missing_prob_warn["emergency_active"] is False
        assert missing_prob_warn["emergency_alarm_active"] is False

        # 14. Monitoring stopped (session deletion) cleans up session completely
        assert client.delete(f"/api/monitor/session/{s1}").status_code == 200
        assert client.post(f"/api/monitor/session/{s1}/acknowledge").status_code == 404
        assert client.delete(f"/api/monitor/session/{s2}").status_code == 200

    print("ALL EMERGENCY WARNING HYSTERESIS & RECOVERY TESTS PASSED")


if __name__ == "__main__":
    run_tests()
