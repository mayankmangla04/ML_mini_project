import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Camera,
  Eye,
  Gauge,
  Play,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import {
  createMonitoringSession,
  deleteMonitoringSession,
  resetMonitoringSession,
  updateMonitoringAudio,
  uploadMonitorFrame,
} from "../services/api";
import MetricCard from "../components/MetricCard";
import StatusBadge from "../components/StatusBadge";
import TelemetryTrendChart from "../components/TelemetryTrendChart";
import { formatMetricNumber } from "../utils/formatters";
import {
  resetAudioCooldown,
  stopAllAudioAlerts,
  triggerWarningChime,
  unlockAudioAlert,
} from "../utils/audioAlert";

const TARGET_FRAME_INTERVAL_MS = 145; // ~6.9 FPS max, serialized so requests never overlap
const CAPTURE_WIDTH = 480;
const JPEG_QUALITY = 0.72;
const MAX_CONSECUTIVE_ERRORS = 5;
const HISTORY_LIMIT = 45;

export default function LiveMonitoringPage() {
  const { health, monitoringState, setMonitoringState } = usePlatform();

  const videoRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const captureCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const isStreamingRef = useRef(false);
  const activeSessionIdRef = useRef(null);
  const timerRef = useRef(null);
  const abortControllerRef = useRef(null);
  const audioEnabledRef = useRef(monitoringState.audioEnabled);
  const clientFrameTimesRef = useRef([]);
  const consecutiveErrorsRef = useRef(0);

  const [cameraError, setCameraError] = useState(null);
  const [sessionBusy, setSessionBusy] = useState(false);

  useEffect(() => {
    audioEnabledRef.current = monitoringState.audioEnabled;
  }, [monitoringState.audioEnabled]);

  const clearOverlayCanvas = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const drawFaceOverlay = useCallback((telemetry) => {
    const canvas = overlayCanvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    const displayW = video.clientWidth;
    const displayH = video.clientHeight;
    if (!displayW || !displayH) return;

    if (canvas.width !== displayW || canvas.height !== displayH) {
      canvas.width = displayW;
      canvas.height = displayH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, displayW, displayH);

    if (!telemetry?.faces?.length || !telemetry?.frame_size?.width || !telemetry?.frame_size?.height) {
      return;
    }

    const scaleX = displayW / telemetry.frame_size.width;
    const scaleY = displayH / telemetry.frame_size.height;

    for (const face of telemetry.faces) {
      const [minX, minY, maxX, maxY] = face.bbox;
      const x = minX * scaleX;
      const y = minY * scaleY;
      const w = (maxX - minX) * scaleX;
      const h = (maxY - minY) * scaleY;
      const corner = Math.max(10, Math.min(22, Math.min(w, h) * 0.2));

      const isPrimary = Boolean(face.is_primary);
      const color = isPrimary ? "#14b8a6" : "#94a3b8";

      ctx.strokeStyle = color;
      ctx.lineWidth = isPrimary ? 2.5 : 1.5;

      // Subtle corner brackets (matching desktop visualizer style, no face mesh clutter)
      ctx.beginPath();
      ctx.moveTo(x, y + corner);
      ctx.lineTo(x, y);
      ctx.lineTo(x + corner, y);

      ctx.moveTo(x + w - corner, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + corner);

      ctx.moveTo(x, y + h - corner);
      ctx.lineTo(x, y + h);
      ctx.lineTo(x + corner, y + h);

      ctx.moveTo(x + w - corner, y + h);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x + w, y + h - corner);
      ctx.stroke();

      const label = isPrimary ? `Driver #${face.face_id}` : `Face #${face.face_id}`;
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      const textWidth = ctx.measureText(label).width;
      const labelY = Math.max(18, y - 6);
      ctx.fillStyle = "rgba(12, 18, 32, 0.82)";
      ctx.fillRect(x, labelY - 13, textWidth + 10, 17);
      ctx.fillStyle = color;
      ctx.fillText(label, x + 5, labelY - 1);
    }
  }, []);

  const stopMonitoring = useCallback(
    async (customError = null) => {
      isStreamingRef.current = false;
      const sidToDelete = activeSessionIdRef.current;
      activeSessionIdRef.current = null;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
        streamRef.current = null;
      }

      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }

      clearOverlayCanvas();
      resetAudioCooldown();
      clientFrameTimesRef.current = [];
      consecutiveErrorsRef.current = 0;

      setMonitoringState((prev) => ({
        ...prev,
        active: false,
        connecting: false,
        sessionId: null,
        telemetry: null,
        history: [],
        fps: 0,
        error: customError,
      }));

      if (sidToDelete) {
        try {
          await deleteMonitoringSession(sidToDelete);
        } catch {
          // Session cleanup errors do not block stop
        }
      }
    },
    [clearOverlayCanvas, setMonitoringState]
  );

  // Stop camera tracks and timers cleanly on unmount
  useEffect(() => {
    return () => {
      stopMonitoring(null);
    };
  }, [stopMonitoring]);

  const scheduleNextFrame = useCallback(
    (delayMs) => {
      if (!isStreamingRef.current) return;
      timerRef.current = setTimeout(async () => {
        if (!isStreamingRef.current) return;

        const video = videoRef.current;
        const sessionId = activeSessionIdRef.current;
        if (!video || !sessionId || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
          scheduleNextFrame(100);
          return;
        }

        const startedAt = performance.now();
        try {
          if (!captureCanvasRef.current) {
            captureCanvasRef.current = document.createElement("canvas");
          }
          const capCanvas = captureCanvasRef.current;
          const capW = Math.min(CAPTURE_WIDTH, video.videoWidth);
          const capH = Math.max(1, Math.round((capW * video.videoHeight) / video.videoWidth));
          if (capCanvas.width !== capW || capCanvas.height !== capH) {
            capCanvas.width = capW;
            capCanvas.height = capH;
          }

          const capCtx = capCanvas.getContext("2d");
          // Mirror horizontally to match mirrored <video> preview orientation
          capCtx.save();
          capCtx.translate(capW, 0);
          capCtx.scale(-1, 1);
          capCtx.drawImage(video, 0, 0, capW, capH);
          capCtx.restore();

          const blob = await new Promise((resolve) =>
            capCanvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY)
          );
          if (!blob || !isStreamingRef.current || activeSessionIdRef.current !== sessionId) {
            return;
          }

          const controller = new AbortController();
          abortControllerRef.current = controller;

          const telemetry = await uploadMonitorFrame(sessionId, blob, false, controller.signal);

          // Discard stale response if session stopped or changed while request was in flight
          if (!isStreamingRef.current || activeSessionIdRef.current !== sessionId) {
            return;
          }

          consecutiveErrorsRef.current = 0;

          // Compute real client round-trip FPS
          const now = performance.now();
          clientFrameTimesRef.current.push(now);
          if (clientFrameTimesRef.current.length > 15) {
            clientFrameTimesRef.current.shift();
          }
          let clientFps = 0;
          if (clientFrameTimesRef.current.length >= 2) {
            const spanSec =
              (clientFrameTimesRef.current[clientFrameTimesRef.current.length - 1] -
                clientFrameTimesRef.current[0]) /
              1000;
            clientFps = spanSec > 0 ? (clientFrameTimesRef.current.length - 1) / spanSec : 0;
          }

          drawFaceOverlay(telemetry);

          if (
            audioEnabledRef.current &&
            telemetry?.warning?.state === "WARNING" &&
            telemetry?.warning?.audio_alert
          ) {
            triggerWarningChime();
          }

          setMonitoringState((prev) => {
            const nextHistory = [...prev.history];
            if (telemetry?.prediction?.is_available) {
              nextHistory.push({
                timestamp: telemetry.timestamp,
                drowsyProb: telemetry.prediction.probabilities?.Drowsy ?? 0,
                ear: telemetry.features?.ear ?? null,
              });
              if (nextHistory.length > HISTORY_LIMIT) {
                nextHistory.shift();
              }
            }
            return {
              ...prev,
              telemetry,
              history: nextHistory,
              fps: Number(clientFps.toFixed(1)),
              error: null,
            };
          });
        } catch (err) {
          if (err?.name === "AbortError" || !isStreamingRef.current) {
            return;
          }
          consecutiveErrorsRef.current += 1;
          const msg = err?.message || "Frame upload error.";
          setMonitoringState((prev) => ({ ...prev, error: msg }));

          if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_ERRORS) {
            await stopMonitoring(
              `Stopped after ${MAX_CONSECUTIVE_ERRORS} consecutive backend errors: ${msg}`
            );
            return;
          }
        }

        if (isStreamingRef.current) {
          const elapsed = performance.now() - startedAt;
          const waitMs = Math.max(20, TARGET_FRAME_INTERVAL_MS - elapsed);
          scheduleNextFrame(waitMs);
        }
      }, delayMs);
    },
    [drawFaceOverlay, setMonitoringState, stopMonitoring]
  );

  const handleStartMonitoring = async () => {
    if (sessionBusy || isStreamingRef.current) return;

    setCameraError(null);
    setSessionBusy(true);
    setMonitoringState((prev) => ({ ...prev, connecting: true, error: null }));

    try {
      await unlockAudioAlert();

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Browser webcam access (getUserMedia) is not supported in this browser.");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false,
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          stopMonitoring("Webcam was disconnected or permission was revoked.");
        };
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      const session = await createMonitoringSession({
        audioEnabled: monitoringState.audioEnabled,
      });

      activeSessionIdRef.current = session.session_id;
      isStreamingRef.current = true;
      consecutiveErrorsRef.current = 0;
      clientFrameTimesRef.current = [];

      setMonitoringState((prev) => ({
        ...prev,
        active: true,
        connecting: false,
        sessionId: session.session_id,
        telemetry: null,
        history: [],
        fps: 0,
        error: null,
      }));

      scheduleNextFrame(80);
    } catch (err) {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      let friendlyMsg = err?.message || "Failed to start camera monitoring.";
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        friendlyMsg = "Camera permission denied. Allow webcam access in browser settings and retry.";
      } else if (err?.name === "NotFoundError" || err?.name === "DevicesNotFoundError") {
        friendlyMsg = "No webcam device found on this system.";
      }
      setCameraError(friendlyMsg);
      setMonitoringState((prev) => ({
        ...prev,
        active: false,
        connecting: false,
        sessionId: null,
        error: friendlyMsg,
      }));
    } finally {
      setSessionBusy(false);
    }
  };

  const handleResetSession = async () => {
    const sid = activeSessionIdRef.current || monitoringState.sessionId;
    if (!sid) return;
    setSessionBusy(true);
    try {
      await resetMonitoringSession(sid);
      resetAudioCooldown();
      clearOverlayCanvas();
      clientFrameTimesRef.current = [];
      setMonitoringState((prev) => ({
        ...prev,
        telemetry: null,
        history: [],
        fps: 0,
        error: null,
      }));
    } catch (err) {
      setMonitoringState((prev) => ({ ...prev, error: err.message }));
    } finally {
      setSessionBusy(false);
    }
  };

  const handleToggleAudio = async () => {
    const nextEnabled = !monitoringState.audioEnabled;
    audioEnabledRef.current = nextEnabled;
    if (!nextEnabled) {
      stopAllAudioAlerts();
    } else {
      await unlockAudioAlert();
    }
    setMonitoringState((prev) => ({ ...prev, audioEnabled: nextEnabled }));

    const sid = activeSessionIdRef.current || monitoringState.sessionId;
    if (sid) {
      try {
        await updateMonitoringAudio(sid, nextEnabled);
      } catch (err) {
        setMonitoringState((prev) => ({ ...prev, error: err.message }));
      }
    }
  };

  const telemetry = monitoringState.telemetry;
  const features = telemetry?.features;
  const prediction = telemetry?.prediction;
  const temporal = telemetry?.temporal;
  const warning = telemetry?.warning;

  const warningTone =
    warning?.state === "WARNING"
      ? "red"
      : warning?.state === "ADVISORY"
      ? "amber"
      : warning?.state === "NORMAL"
      ? "green"
      : "slate";

  const drowsyProb =
    prediction?.is_available && prediction?.probabilities?.Drowsy != null
      ? `${prediction.probabilities.Drowsy}%`
      : "N/A";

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
            tone={monitoringState.sessionId ? "teal" : "slate"}
          />
        </div>
      </div>

      {/* Warning Banner & Controls */}
      <div
        className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
          warning?.state === "WARNING"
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
                warning?.state === "WARNING"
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
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-100">
                Warning State: {warning?.state || "AWAITING STREAM"}
              </span>
              <StatusBadge label={warning?.state || "IDLE"} tone={warningTone} />
            </div>
            <p className="mt-0.5 text-xs text-slate-300">
              {warning?.reason ||
                "Click Start Monitoring to grant webcam access and stream live frames to the ML backend."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {!monitoringState.active ? (
            <button
              type="button"
              onClick={handleStartMonitoring}
              disabled={sessionBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-navy-950 transition hover:bg-teal-400 disabled:opacity-60"
            >
              <Play className="h-3.5 w-3.5" />
              {monitoringState.connecting ? "Connecting..." : "Start Monitoring"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => stopMonitoring(null)}
              disabled={sessionBusy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
            >
              <Square className="h-3.5 w-3.5" />
              Stop Monitoring
            </button>
          )}

          <button
            type="button"
            onClick={handleResetSession}
            disabled={!monitoringState.sessionId || sessionBusy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-navy-850 disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>

          <button
            type="button"
            onClick={handleToggleAudio}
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

      {(cameraError || monitoringState.error) && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
          {cameraError || monitoringState.error}
        </div>
      )}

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
                tone={monitoringState.active ? "teal" : "slate"}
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
                  {drowsyProb}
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
