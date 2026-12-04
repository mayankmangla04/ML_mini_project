import React, { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  BellOff,
  Camera,
  Eye,
  Gauge,
  MapPin,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import MetricCard from "../components/MetricCard";
import NearbySafeStopsPanel from "../components/NearbySafeStopsPanel";
import StatusBadge from "../components/StatusBadge";
import TelemetryTrendChart from "../components/TelemetryTrendChart";
import { formatMetricNumber } from "../utils/formatters";

function formatEpochTimestamp(epochSec) {
  if (!epochSec) return "Unavailable";
  try {
    return new Date(epochSec * 1000).toLocaleString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "Unavailable";
  }
}

export default function LiveMonitoringPage() {
  const {
    health,
    monitoringState,
    attachMonitorElements,
    startMonitoring,
    stopMonitoring,
    resetMonitoring,
    toggleMonitoringAudio,
    enableAudioAlertGesture,
    acknowledgeEmergencyAlarm,
  } = usePlatform();

  const videoRef = useRef(null);
  const overlayCanvasRef = useRef(null);

  useEffect(() => {
    attachMonitorElements(videoRef.current, overlayCanvasRef.current);
    return () => {
      attachMonitorElements(null, null);
    };
  }, [attachMonitorElements]);

  const telemetry = monitoringState.telemetry;
  const features = telemetry?.features;
  const prediction = telemetry?.prediction;
  const temporal = telemetry?.temporal;
  const warning = telemetry?.warning;

  const isCritical = Boolean(
    monitoringState.active &&
      (warning?.emergency_active || warning?.severity === "CRITICAL")
  );

  const warningTone = isCritical
    ? "red"
    : warning?.state === "WARNING"
    ? "red"
    : warning?.state === "ADVISORY"
    ? "amber"
    : warning?.state === "NORMAL"
    ? "green"
    : "slate";

  const drowsyProb =
    prediction?.is_available && prediction?.probabilities?.Drowsy != null
      ? `${prediction.probabilities.Drowsy}%`
      : "Unavailable";

  const smoothedDrowsyProb =
    temporal?.is_valid && temporal?.smoothed_prob_drowsy != null
      ? `${temporal.smoothed_prob_drowsy}%`
      : "Unavailable";

  const perclosDisplay =
    temporal?.is_valid && temporal?.perclos != null
      ? `${temporal.perclos}%`
      : "Unavailable";

  const emergencyStatusText = !isCritical
    ? warning?.state || "IDLE"
    : !monitoringState.audioEnabled
    ? "CRITICAL — Visual Warning Active (Audio Muted)"
    : warning?.acknowledged
    ? `CRITICAL — Alarm Acknowledged (Re-alert in ${warning.ack_cooldown_remaining_seconds}s)`
    : monitoringState.audioBlocked
    ? "CRITICAL — Visual Warning Active (Click Enable Audio for Siren)"
    : warning?.recovery_in_progress
    ? `CRITICAL (Siren Active) — Sustained Recovery: ${warning.recovery_elapsed_seconds}s / ${warning.recovery_required_seconds}s`
    : "CRITICAL — Emergency Siren Active";

  const effectiveFps = monitoringState.active
    ? telemetry?.processing_fps || monitoringState.fps || 0
    : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Live Driver Monitoring
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Browser webcam streams ~7 FPS JPEG frames to MediaPipe FaceLandmarker &amp; Random Forest.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge
            label={
              health.data?.status === "ok"
                ? "ML Backend Ready"
                : health.loading
                ? "Checking Backend..."
                : "Backend Offline"
            }
            tone={health.data?.status === "ok" ? "green" : "red"}
            dot
          />
          <StatusBadge
            label={
              monitoringState.sessionId
                ? `Session ${monitoringState.sessionId.slice(0, 8)}`
                : "No Active Session"
            }
            tone={isCritical ? "red" : monitoringState.sessionId ? "teal" : "slate"}
          />
        </div>
      </div>

      {/* Prominent Immediate Stop Emergency Warning Panel */}
      {isCritical && (
        <section
          role="alert"
          aria-live="assertive"
          className="rounded-xl border-2 border-rose-500 bg-rose-950/90 p-5 text-rose-50 shadow-xl shadow-rose-950/70"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex items-start gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-rose-300/70 bg-rose-600 text-white shadow-md">
                <ShieldAlert className="h-7 w-7" />
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold tracking-tight text-white sm:text-xl">
                    HIGH DROWSINESS DETECTED
                  </h2>
                  <span className="rounded-md bg-rose-600 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider text-white">
                    {warning?.severity || "CRITICAL"}
                  </span>
                </div>
                <p className="text-base font-bold uppercase tracking-wide text-rose-200">
                  STOP DRIVING SAFELY
                </p>
                <p className="max-w-2xl text-sm text-rose-100">
                  Pull over at the nearest safe, designated stopping location. Do not continue driving while drowsy.
                </p>
                {warning?.recovery_in_progress && (
                  <p className="text-xs font-semibold text-amber-200">
                    Alert recovery detected — maintaining critical warning until sustained recovery completes ({warning.recovery_elapsed_seconds}s / {warning.recovery_required_seconds}s).
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {monitoringState.audioEnabled && monitoringState.audioBlocked && (
                <button
                  type="button"
                  onClick={enableAudioAlertGesture}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-400 px-4 py-2.5 text-xs font-bold text-navy-950 transition hover:bg-amber-300"
                >
                  <Volume2 className="h-4 w-4" />
                  Enable Audio Alert
                </button>
              )}

              {!warning?.acknowledged ? (
                <button
                  type="button"
                  onClick={acknowledgeEmergencyAlarm}
                  disabled={monitoringState.ackBusy}
                  className="inline-flex items-center gap-2 rounded-lg border border-white/60 bg-white px-4 py-2.5 text-xs font-extrabold text-rose-950 shadow transition hover:bg-rose-100 disabled:opacity-60"
                >
                  <BellOff className="h-4 w-4" />
                  Acknowledge Alarm
                </button>
              ) : (
                <div className="inline-flex items-center gap-2 rounded-lg border border-rose-400/60 bg-rose-900/80 px-3.5 py-2 text-xs font-semibold text-rose-100">
                  <BellOff className="h-4 w-4 text-rose-300" />
                  Alarm Silenced — Re-alert in {warning.ack_cooldown_remaining_seconds}s
                </div>
              )}

              <Link
                to="/stops"
                className="inline-flex items-center gap-2 rounded-lg border border-rose-400/70 bg-rose-800/80 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-rose-700"
              >
                <MapPin className="h-4 w-4" />
                Find Nearest Rest Stop
              </Link>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-rose-500/40 pt-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300">
                Warning Reason
              </div>
              <div className="mt-1 text-xs font-semibold text-white">
                {warning?.emergency_reason || warning?.reason || "Unavailable"}
              </div>
            </div>

            <div className="rounded-lg border border-rose-500/40 bg-rose-950/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300">
                Drowsiness Probability
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-white">
                {drowsyProb}
                {temporal?.is_valid && temporal?.smoothed_prob_drowsy != null && (
                  <span className="ml-1.5 text-[11px] font-normal text-rose-200">
                    (EMA {smoothedDrowsyProb})
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-rose-500/40 bg-rose-950/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300">
                PERCLOS (60s)
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-white">
                {perclosDisplay}
              </div>
            </div>

            <div className="rounded-lg border border-rose-500/40 bg-rose-950/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300">
                Warning Timestamp
              </div>
              <div className="mt-1 font-mono text-xs font-semibold text-white">
                {formatEpochTimestamp(warning?.emergency_started_at || telemetry?.timestamp)}
              </div>
            </div>

            <div className="rounded-lg border border-rose-500/40 bg-rose-950/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-rose-300">
                Current Status
              </div>
              <div className="mt-1 text-xs font-semibold text-white">
                {emergencyStatusText}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Browser Autoplay Gesture Prompt (shown if audio is enabled but browser suspended AudioContext) */}
      {monitoringState.active &&
        monitoringState.audioEnabled &&
        !monitoringState.audioUnlocked && (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between">
            <span>
              Browser audio alerts require an explicit click gesture before Web Audio alarms can sound.
            </span>
            <button
              type="button"
              onClick={enableAudioAlertGesture}
              className="inline-flex items-center gap-1.5 self-start rounded-md bg-amber-400 px-3 py-1.5 text-xs font-semibold text-navy-950 hover:bg-amber-300 sm:self-auto"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Enable Audio Alerts
            </button>
          </div>
        )}

      {/* Warning Banner & Controls */}
      <div
        className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
          isCritical || warning?.state === "WARNING"
            ? "border-rose-500/50 bg-rose-950/30"
            : warning?.state === "ADVISORY"
            ? "border-amber-500/40 bg-amber-950/20"
            : "border-slate-800 bg-navy-900/90"
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-700 bg-navy-950">
            <AlertTriangle
              className={`h-5 w-5 ${
                isCritical || warning?.state === "WARNING"
                  ? "text-rose-400"
                  : warning?.state === "ADVISORY"
                  ? "text-amber-400"
                  : warning?.state === "NORMAL"
                  ? "text-emerald-400"
                  : "text-slate-400"
              }`}
            />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-100">
                Warning State: {isCritical ? "CRITICAL" : warning?.state || "AWAITING STREAM"}
              </span>
              <StatusBadge
                label={isCritical ? "CRITICAL" : warning?.state || "IDLE"}
                tone={warningTone}
              />
            </div>
            <p className="mt-0.5 text-xs text-slate-300">
              {isCritical
                ? warning?.emergency_reason || warning?.reason
                : warning?.reason ||
                  "Click Start Monitoring to grant webcam access and stream live frames to the ML backend."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {!monitoringState.active ? (
            <button
              type="button"
              onClick={startMonitoring}
              disabled={monitoringState.sessionBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-navy-950 transition hover:bg-teal-400 disabled:opacity-60"
            >
              <Play className="h-3.5 w-3.5" />
              {monitoringState.connecting ? "Connecting..." : "Start Monitoring"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => stopMonitoring(null)}
              disabled={monitoringState.sessionBusy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
            >
              <Square className="h-3.5 w-3.5" />
              Stop Monitoring
            </button>
          )}

          <button
            type="button"
            onClick={resetMonitoring}
            disabled={!monitoringState.sessionId || monitoringState.sessionBusy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-navy-850 disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>

          <button
            type="button"
            onClick={toggleMonitoringAudio}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-navy-850"
          >
            {monitoringState.audioEnabled ? (
              <>
                <Volume2 className="h-3.5 w-3.5 text-teal-400" /> Audio On
              </>
            ) : (
              <>
                <VolumeX className="h-3.5 w-3.5 text-slate-400" /> Audio Muted
              </>
            )}
          </button>
        </div>
      </div>

      {(monitoringState.cameraError || monitoringState.error) && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
          {monitoringState.cameraError || monitoringState.error}
        </div>
      )}

      {/* Tiered Automatic GPS Nearby Safe Rest Stop Recommendations */}
      <NearbySafeStopsPanel
        warningLevel={
          isCritical
            ? "CRITICAL"
            : monitoringState.active
            ? warning?.state || "NORMAL"
            : "IDLE"
        }
      />

      {/* Webcam + Live Bounding Box Overlay + Classifier Telemetry */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-4 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-300">
              <Camera className="h-4 w-4 text-teal-400" />
              Live Webcam &amp; Face Overlay
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] text-slate-400">
                Frames: {telemetry?.frame_count ?? 0} | {effectiveFps} FPS
              </span>
              <StatusBadge
                label={monitoringState.active ? "STREAMING" : "STOPPED"}
                tone={monitoringState.active ? (isCritical ? "red" : "teal") : "slate"}
                dot={monitoringState.active}
              />
            </div>
          </div>

          <div className="relative flex min-h-[260px] items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-navy-950">
            <div className={`relative w-full ${monitoringState.active ? "block" : "hidden"}`}>
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="block h-auto w-full scale-x-[-1]"
              />
              <canvas
                ref={overlayCanvasRef}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
            </div>

            {!monitoringState.active && (
              <div className="px-4 py-12 text-center">
                <Camera className="mx-auto h-10 w-10 text-slate-600" />
                <p className="mt-2 text-sm font-medium text-slate-300">
                  Webcam Stream Inactive
                </p>
                <p className="mt-1 max-w-sm text-xs text-slate-500">
                  Start monitoring to stream webcam frames to the Random Forest classifier and receive real-time fatigue alerts.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* ML Classifier & Head Pose Readout */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Random Forest Classification
              </span>
              <StatusBadge
                label={prediction?.is_available ? prediction.predicted_label : "AWAITING DATA"}
                tone={
                  prediction?.predicted_label === "Drowsy"
                    ? "red"
                    : prediction?.predicted_label === "Not Drowsy"
                    ? "green"
                    : "slate"
                }
              />
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-3">
                <div className="text-[11px] text-slate-400">Face Detected</div>
                <div className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {telemetry
                    ? telemetry.faces_detected > 0
                      ? `Yes (${telemetry.faces_detected})`
                      : "No (0)"
                    : "N/A"}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-3">
                <div className="text-[11px] text-slate-400">Drowsiness Prob.</div>
                <div className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {prediction?.is_available && prediction?.probabilities?.Drowsy != null
                    ? `${prediction.probabilities.Drowsy}%`
                    : "N/A"}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-3">
                <div className="text-[11px] text-slate-400">Model Confidence</div>
                <div className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {prediction?.is_available ? `${prediction.confidence}%` : "N/A"}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-3">
                <div className="text-[11px] text-slate-400">PERCLOS (60s)</div>
                <div className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {temporal?.is_valid ? `${temporal.perclos}%` : "N/A"}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Head Pose Angles (Degrees)
              </span>
              <span className="font-mono text-[11px] text-slate-500">solvePnP</span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2.5 text-center">
              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-2.5">
                <div className="text-[11px] text-slate-400">Yaw</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
                  {features?.yaw != null ? formatMetricNumber(features.yaw, 1, "°") : "N/A"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-2.5">
                <div className="text-[11px] text-slate-400">Pitch</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
                  {features?.pitch != null ? formatMetricNumber(features.pitch, 1, "°") : "N/A"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-2.5">
                <div className="text-[11px] text-slate-400">Roll</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
                  {features?.roll != null ? formatMetricNumber(features.roll, 1, "°") : "N/A"}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* EAR, MAR, Blinks, Yawns, Frames/FPS */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Eye Aspect Ratio (EAR)"
          value={features?.ear != null ? formatMetricNumber(features.ear, 3) : "N/A"}
          subtext={`Left: ${features?.left_ear != null ? formatMetricNumber(features.left_ear, 3) : "N/A"} | Right: ${features?.right_ear != null ? formatMetricNumber(features.right_ear, 3) : "N/A"}`}
          icon={Eye}
        />
        <MetricCard
          label="Mouth Aspect Ratio (MAR)"
          value={features?.mar != null ? formatMetricNumber(features.mar, 3) : "N/A"}
          subtext={`Yawns (60s): ${temporal?.is_valid ? temporal.yawn_count : "N/A"}`}
          icon={Activity}
        />
        <MetricCard
          label="Blinks & Closure"
          value={temporal?.is_valid ? `${temporal.blink_count} (${temporal.blink_rate_bpm}/m)` : "N/A"}
          subtext={`Closed duration: ${temporal?.is_valid ? `${temporal.current_close_duration}s` : "N/A"}`}
          icon={Eye}
        />
        <MetricCard
          label="Stream Throughput"
          value={monitoringState.active ? `${effectiveFps} FPS` : "0 FPS"}
          subtext={`Processed frames: ${telemetry?.frame_count ?? 0} | Head away: ${temporal?.is_valid ? `${temporal.head_deviation_duration}s` : "N/A"}`}
          icon={Gauge}
        />
      </div>

      {/* Real Timestamped Probability Trend Chart */}
      <TelemetryTrendChart samples={monitoringState.history} />
    </div>
  );
}
