import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  acknowledgeMonitoringAlarm,
  calculateRoute,
  checkHealth,
  createMonitoringSession,
  deleteMonitoringSession,
  fetchRecommendedStops,
  resetMonitoringSession,
  updateMonitoringAudio,
  uploadMonitorFrame,
} from "../services/api";
import { STOP_CATEGORY_OPTIONS, buildRouteSignature } from "../utils/formatters";
import {
  getAudioPlaybackState,
  resetAudioCooldown,
  startEmergencyAlarmLoop,
  stopAllAudioAlerts,
  stopEmergencyAlarm,
  triggerWarningChime,
  unlockAudioAlert,
} from "../utils/audioAlert";
import {
  DEFAULT_GPS_STOP_THROTTLE,
  GPS_SAFE_STOP_CATEGORIES,
  mapGeolocationError,
  shouldFetchNearbyStops,
} from "../utils/gpsStops";

const STORAGE_KEY = "driveguard_platform_v1";
const TARGET_FRAME_INTERVAL_MS = 145; // ~6.9 FPS max, serialized so requests never overlap
const CAPTURE_WIDTH = 480;
const JPEG_QUALITY = 0.72;
const MAX_CONSECUTIVE_ERRORS = 5;
const HISTORY_LIMIT = 45;

const DEFAULT_JOURNEY = {
  sourceQuery: "",
  destinationQuery: "",
  origin: null,
  destination: null,
  totalBudget: 5000,
  vehicleType: "Car / Sedan",
  fuelType: "Petrol",
  mileage: 16,
  fuelPrice: 96,
  preferredCategories: STOP_CATEGORY_OPTIONS.map((c) => c.id),
  searchRadiusKm: 3,
};

const DEFAULT_BUDGET_INPUTS = {
  fuelActual: "",
  foodEstimated: 600,
  foodActual: "",
  hotelEstimated: 0,
  hotelActual: "",
  miscEstimated: 300,
  miscActual: "",
};

function loadPersistedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const PlatformContext = createContext(null);

export function PlatformProvider({ children }) {
  const persisted = loadPersistedState();

  const [health, setHealth] = useState({
    loading: true,
    data: null,
    error: null,
    lastCheckedAt: null,
  });

  const [journeyForm, setJourneyForm] = useState(
    () => ({ ...DEFAULT_JOURNEY, ...(persisted?.journeyForm || {}) })
  );

  const [budgetInputs, setBudgetInputs] = useState(
    () => ({ ...DEFAULT_BUDGET_INPUTS, ...(persisted?.budgetInputs || {}) })
  );

  const [recentJourneys, setRecentJourneys] = useState(
    () => (Array.isArray(persisted?.recentJourneys) ? persisted.recentJourneys : [])
  );

  const [routeState, setRouteState] = useState({
    loading: false,
    data: persisted?.lastRoute || null,
    error: null,
  });

  const [stopsState, setStopsState] = useState({
    loading: false,
    data: null,
    error: null,
    sortBy: "nearest",
    categories: persisted?.journeyForm?.preferredCategories || DEFAULT_JOURNEY.preferredCategories,
    routeSignature: buildRouteSignature(persisted?.lastRoute || null),
    searchRadiusKm: persisted?.journeyForm?.searchRadiusKm || DEFAULT_JOURNEY.searchRadiusKm,
  });

  const [monitoringState, setMonitoringState] = useState({
    active: false,
    connecting: false,
    sessionBusy: false,
    ackBusy: false,
    sessionId: null,
    audioEnabled: true,
    audioUnlocked: false,
    audioBlocked: false,
    telemetry: null,
    history: [],
    error: null,
    cameraError: null,
    fps: 0,
  });

  // Opt-in live GPS nearby rest-stop state (never persisted to localStorage)
  const [gpsStopsState, setGpsStopsState] = useState({
    optIn: false,
    watching: false,
    permissionState: "idle", // "idle" | "requesting" | "granted" | "denied" | "unavailable" | "error"
    error: null,
    position: null,
    loading: false,
    stopsError: null,
    data: null,
    lastFetchedAtMs: 0,
    lastFetchedPosition: null,
    searchRadiusKm: DEFAULT_GPS_STOP_THROTTLE.searchRadiusKm,
  });

  // Refs shared across route changes so monitoring & emergency warnings persist across pages
  const videoElRef = useRef(null);
  const overlayCanvasElRef = useRef(null);
  const captureCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const isStreamingRef = useRef(false);
  const activeSessionIdRef = useRef(null);
  const timerRef = useRef(null);
  const abortControllerRef = useRef(null);
  const audioEnabledRef = useRef(monitoringState.audioEnabled);
  const clientFrameTimesRef = useRef([]);
  const consecutiveErrorsRef = useRef(0);
  const sessionBusyRef = useRef(false);
  const latestTelemetryRef = useRef(null);

  // Refs for GPS watchPosition & Overpass request throttling
  const gpsOptInRef = useRef(false);
  const gpsWatchIdRef = useRef(null);
  const gpsPositionRef = useRef(null);
  const gpsLastFetchPosRef = useRef(null);
  const gpsLastFetchAtRef = useRef(0);
  const gpsFetchingRef = useRef(false);
  const gpsLastWarningLevelRef = useRef("NORMAL");
  const gpsHasLoadedRef = useRef(false);
  const gpsRadiusRef = useRef(DEFAULT_GPS_STOP_THROTTLE.searchRadiusKm);

  useEffect(() => {
    audioEnabledRef.current = monitoringState.audioEnabled;
  }, [monitoringState.audioEnabled]);

  useEffect(() => {
    latestTelemetryRef.current = monitoringState.telemetry;
  }, [monitoringState.telemetry]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          journeyForm,
          budgetInputs,
          recentJourneys: recentJourneys.slice(0, 5),
          lastRoute: routeState.data,
        })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [journeyForm, budgetInputs, recentJourneys, routeState.data]);

  const clearOverlayCanvas = useCallback(() => {
    const canvas = overlayCanvasElRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const drawFaceOverlay = useCallback((telemetry) => {
    const canvas = overlayCanvasElRef.current;
    const video = videoElRef.current;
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
    const isCritical = Boolean(
      telemetry?.warning?.emergency_active || telemetry?.warning?.severity === "CRITICAL"
    );

    for (const face of telemetry.faces) {
      const [minX, minY, maxX, maxY] = face.bbox;
      const x = minX * scaleX;
      const y = minY * scaleY;
      const w = (maxX - minX) * scaleX;
      const h = (maxY - minY) * scaleY;
      const corner = Math.max(10, Math.min(22, Math.min(w, h) * 0.2));

      const isPrimary = Boolean(face.is_primary);
      const color = isPrimary ? (isCritical ? "#fb7185" : "#14b8a6") : "#94a3b8";

      ctx.strokeStyle = color;
      ctx.lineWidth = isPrimary ? 2.5 : 1.5;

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

  const syncWarningAudio = useCallback((warning) => {
    if (!isStreamingRef.current || !audioEnabledRef.current || !warning) {
      stopEmergencyAlarm();
      return { blocked: false };
    }

    if (warning.emergency_active && warning.emergency_alarm_active) {
      const res = startEmergencyAlarmLoop();
      return { blocked: res.blocked };
    }

    stopEmergencyAlarm();

    if (
      warning.state === "WARNING" &&
      warning.severity !== "CRITICAL" &&
      warning.audio_alert
    ) {
      triggerWarningChime();
    }
    return { blocked: false };
  }, []);

  const clearGpsWatch = useCallback(() => {
    if (gpsWatchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
    }
  }, []);

  const fetchNearbyGpsStops = useCallback(async (position, { radiusKm, force = false } = {}) => {
    if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) {
      return null;
    }
    if (gpsFetchingRef.current) {
      return null;
    }
    if (!force && !gpsOptInRef.current) {
      return null;
    }

    const effectiveRadius = Number(radiusKm ?? gpsRadiusRef.current ?? DEFAULT_GPS_STOP_THROTTLE.searchRadiusKm);
    gpsFetchingRef.current = true;
    setGpsStopsState((prev) => ({ ...prev, loading: true, stopsError: null }));

    try {
      const data = await fetchRecommendedStops({
        routeCoordinates: null,
        searchRadiusKm: effectiveRadius,
        categories: GPS_SAFE_STOP_CATEGORIES,
        currentPosition: { lat: position.lat, lon: position.lon },
        sortBy: "safe_priority",
        limit: 15,
      });

      const nowMs = Date.now();
      gpsLastFetchPosRef.current = { lat: position.lat, lon: position.lon };
      gpsLastFetchAtRef.current = nowMs;
      gpsHasLoadedRef.current = true;

      setGpsStopsState((prev) => ({
        ...prev,
        loading: false,
        stopsError: null,
        data,
        lastFetchedAtMs: nowMs,
        lastFetchedPosition: { lat: position.lat, lon: position.lon },
        searchRadiusKm: effectiveRadius,
      }));
      return data;
    } catch (err) {
      setGpsStopsState((prev) => ({
        ...prev,
        loading: false,
        stopsError: err?.message || "Unable to fetch nearby safe stops from Overpass.",
      }));
      return null;
    } finally {
      gpsFetchingRef.current = false;
    }
  }, []);

  const disableGpsRestStops = useCallback(() => {
    gpsOptInRef.current = false;
    clearGpsWatch();
    gpsPositionRef.current = null;
    gpsLastFetchPosRef.current = null;
    gpsLastFetchAtRef.current = 0;
    gpsHasLoadedRef.current = false;
    gpsLastWarningLevelRef.current = "NORMAL";

    setGpsStopsState((prev) => ({
      ...prev,
      optIn: false,
      watching: false,
      permissionState: prev.permissionState === "denied" ? "denied" : "idle",
      position: null,
      loading: false,
      stopsError: null,
      data: null,
      lastFetchedAtMs: 0,
      lastFetchedPosition: null,
    }));
  }, [clearGpsWatch]);

  const enableGpsRestStops = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      gpsOptInRef.current = false;
      setGpsStopsState((prev) => ({
        ...prev,
        optIn: false,
        watching: false,
        permissionState: "unavailable",
        error: "Browser geolocation is not supported on this device.",
      }));
      return;
    }

    clearGpsWatch();
    gpsOptInRef.current = true;
    setGpsStopsState((prev) => ({
      ...prev,
      optIn: true,
      watching: true,
      permissionState: "requesting",
      error: null,
      stopsError: null,
    }));

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!gpsOptInRef.current) return;
        const nextPos = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracyMeters: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          timestampMs: pos.timestamp || Date.now(),
        };
        gpsPositionRef.current = nextPos;
        setGpsStopsState((prev) => ({
          ...prev,
          optIn: true,
          watching: true,
          permissionState: "granted",
          error: null,
          position: nextPos,
        }));

        const currentWarn = latestTelemetryRef.current?.warning;
        const warnLevel =
          currentWarn?.severity === "CRITICAL"
            ? "CRITICAL"
            : currentWarn?.state || "NORMAL";
        const decision = shouldFetchNearbyStops({
          nextPosition: nextPos,
          lastFetchPosition: gpsLastFetchPosRef.current,
          lastFetchAtMs: gpsLastFetchAtRef.current,
          nowMs: Date.now(),
          warningLevel: warnLevel,
          lastWarningLevel: gpsLastWarningLevelRef.current,
          hasLoadedOnce: gpsHasLoadedRef.current,
          loading: gpsFetchingRef.current,
        });
        if (decision.shouldFetch) {
          fetchNearbyGpsStops(nextPos, { radiusKm: gpsRadiusRef.current });
        }
      },
      (err) => {
        const mapped = mapGeolocationError(err);
        if (err?.code === 1) {
          gpsOptInRef.current = false;
          clearGpsWatch();
          setGpsStopsState((prev) => ({
            ...prev,
            optIn: false,
            watching: false,
            permissionState: "denied",
            error: mapped.message,
            position: null,
          }));
        } else {
          setGpsStopsState((prev) => ({
            ...prev,
            permissionState: err?.code === 2 ? "unavailable" : "error",
            error: mapped.message,
          }));
        }
      },
      {
        enableHighAccuracy: false,
        maximumAge: 30000,
        timeout: 10000,
      }
    );

    gpsWatchIdRef.current = watchId;
  }, [clearGpsWatch, fetchNearbyGpsStops]);

  const refreshNearbyStopsNow = useCallback(async () => {
    if (gpsPositionRef.current) {
      return fetchNearbyGpsStops(gpsPositionRef.current, {
        radiusKm: gpsRadiusRef.current,
        force: true,
      });
    }
    return null;
  }, [fetchNearbyGpsStops]);

  const setGpsSearchRadiusKm = useCallback(
    (nextRadiusKm) => {
      const parsed = Math.max(1, Math.min(25, Number(nextRadiusKm) || 5));
      gpsRadiusRef.current = parsed;
      setGpsStopsState((prev) => ({ ...prev, searchRadiusKm: parsed }));
      if (gpsOptInRef.current && gpsPositionRef.current) {
        fetchNearbyGpsStops(gpsPositionRef.current, { radiusKm: parsed, force: true });
      }
    },
    [fetchNearbyGpsStops]
  );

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

      if (videoElRef.current) {
        videoElRef.current.srcObject = null;
      }

      clearOverlayCanvas();
      resetAudioCooldown();
      disableGpsRestStops();
      clientFrameTimesRef.current = [];
      consecutiveErrorsRef.current = 0;

      setMonitoringState((prev) => ({
        ...prev,
        active: false,
        connecting: false,
        sessionBusy: false,
        ackBusy: false,
        sessionId: null,
        telemetry: null,
        history: [],
        fps: 0,
        audioBlocked: false,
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
    [clearOverlayCanvas, disableGpsRestStops]
  );

  // Stop camera tracks, GPS watch & emergency alarms cleanly on browser unload or full app unmount
  useEffect(() => {
    const handlePageExit = () => {
      stopEmergencyAlarm();
      clearGpsWatch();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
        streamRef.current = null;
      }
    };
    window.addEventListener("pagehide", handlePageExit);
    window.addEventListener("beforeunload", handlePageExit);
    return () => {
      window.removeEventListener("pagehide", handlePageExit);
      window.removeEventListener("beforeunload", handlePageExit);
      stopMonitoring(null);
    };
  }, [clearGpsWatch, stopMonitoring]);

  const scheduleNextFrame = useCallback(
    (delayMs) => {
      if (!isStreamingRef.current) return;
      timerRef.current = setTimeout(async () => {
        if (!isStreamingRef.current) return;

        const video = videoElRef.current;
        const sessionId = activeSessionIdRef.current;
        if (!video || !sessionId || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
          scheduleNextFrame(120);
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

          if (!isStreamingRef.current || activeSessionIdRef.current !== sessionId) {
            return;
          }

          consecutiveErrorsRef.current = 0;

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
          const audioSync = syncWarningAudio(telemetry?.warning);
          const audioStatus = getAudioPlaybackState();

          const warnLevel =
            telemetry?.warning?.severity === "CRITICAL"
              ? "CRITICAL"
              : telemetry?.warning?.state || "NORMAL";
          if (gpsOptInRef.current && gpsPositionRef.current) {
            const decision = shouldFetchNearbyStops({
              nextPosition: gpsPositionRef.current,
              lastFetchPosition: gpsLastFetchPosRef.current,
              lastFetchAtMs: gpsLastFetchAtRef.current,
              nowMs: Date.now(),
              warningLevel: warnLevel,
              lastWarningLevel: gpsLastWarningLevelRef.current,
              hasLoadedOnce: gpsHasLoadedRef.current,
              loading: gpsFetchingRef.current,
            });
            if (decision.shouldFetch) {
              fetchNearbyGpsStops(gpsPositionRef.current, { radiusKm: gpsRadiusRef.current });
            }
          }
          gpsLastWarningLevelRef.current = warnLevel;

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
              audioUnlocked: audioStatus.unlocked,
              audioBlocked: Boolean(audioSync.blocked),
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
    [drawFaceOverlay, stopMonitoring, syncWarningAudio]
  );

  // Keeps hidden capture video active when navigating away from /monitoring,
  // and binds directly to visible <video> when user returns to /monitoring.
  const ensureHiddenVideoCapture = useCallback(() => {
    if (!isStreamingRef.current || !streamRef.current) return;
    if (!videoElRef.current) {
      const hiddenVideo = document.createElement("video");
      hiddenVideo.muted = true;
      hiddenVideo.playsInline = true;
      hiddenVideo.autoplay = true;
      hiddenVideo.srcObject = streamRef.current;
      hiddenVideo.play().catch(() => {});
      videoElRef.current = hiddenVideo;
    }
  }, []);

  const attachMonitorElements = useCallback(
    (videoEl, overlayCanvasEl) => {
      if (videoEl) {
        videoElRef.current = videoEl;
        overlayCanvasElRef.current = overlayCanvasEl || null;
        if (streamRef.current) {
          if (videoEl.srcObject !== streamRef.current) {
            videoEl.srcObject = streamRef.current;
          }
          videoEl.play().catch(() => {});
        }
      } else {
        overlayCanvasElRef.current = null;
        if (isStreamingRef.current && streamRef.current) {
          videoElRef.current = null;
          ensureHiddenVideoCapture();
        } else {
          videoElRef.current = null;
        }
      }
    },
    [ensureHiddenVideoCapture]
  );

  const startMonitoring = useCallback(async () => {
    if (sessionBusyRef.current || isStreamingRef.current) return;

    sessionBusyRef.current = true;
    setMonitoringState((prev) => ({
      ...prev,
      connecting: true,
      sessionBusy: true,
      cameraError: null,
      error: null,
    }));

    try {
      const unlocked = await unlockAudioAlert();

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
      if (videoElRef.current) {
        videoElRef.current.srcObject = stream;
        await videoElRef.current.play().catch(() => {});
      } else {
        ensureHiddenVideoCapture();
      }

      const session = await createMonitoringSession({
        audioEnabled: audioEnabledRef.current,
      });

      activeSessionIdRef.current = session.session_id;
      isStreamingRef.current = true;
      consecutiveErrorsRef.current = 0;
      clientFrameTimesRef.current = [];

      setMonitoringState((prev) => ({
        ...prev,
        active: true,
        connecting: false,
        sessionBusy: false,
        ackBusy: false,
        sessionId: session.session_id,
        audioUnlocked: unlocked,
        audioBlocked: false,
        telemetry: null,
        history: [],
        fps: 0,
        cameraError: null,
        error: null,
      }));

      scheduleNextFrame(80);
    } catch (err) {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (videoElRef.current) {
        videoElRef.current.srcObject = null;
      }
      let friendlyMsg = err?.message || "Failed to start camera monitoring.";
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        friendlyMsg = "Camera permission denied. Allow webcam access in browser settings and retry.";
      } else if (err?.name === "NotFoundError" || err?.name === "DevicesNotFoundError") {
        friendlyMsg = "No webcam device found on this system.";
      }
      setMonitoringState((prev) => ({
        ...prev,
        active: false,
        connecting: false,
        sessionBusy: false,
        sessionId: null,
        cameraError: friendlyMsg,
        error: friendlyMsg,
      }));
    } finally {
      sessionBusyRef.current = false;
    }
  }, [ensureHiddenVideoCapture, scheduleNextFrame, stopMonitoring]);

  const resetMonitoring = useCallback(async () => {
    const sid = activeSessionIdRef.current || monitoringState.sessionId;
    if (!sid || sessionBusyRef.current) return;
    sessionBusyRef.current = true;
    setMonitoringState((prev) => ({ ...prev, sessionBusy: true }));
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
        audioBlocked: false,
        error: null,
      }));
    } catch (err) {
      setMonitoringState((prev) => ({ ...prev, error: err.message }));
    } finally {
      sessionBusyRef.current = false;
      setMonitoringState((prev) => ({ ...prev, sessionBusy: false }));
    }
  }, [clearOverlayCanvas, monitoringState.sessionId]);

  const toggleMonitoringAudio = useCallback(async () => {
    const nextEnabled = !audioEnabledRef.current;
    audioEnabledRef.current = nextEnabled;
    let unlocked = getAudioPlaybackState().unlocked;

    if (!nextEnabled) {
      stopEmergencyAlarm();
      stopAllAudioAlerts();
    } else {
      unlocked = await unlockAudioAlert();
    }

    setMonitoringState((prev) => ({
      ...prev,
      audioEnabled: nextEnabled,
      audioUnlocked: unlocked,
      audioBlocked: false,
    }));

    const sid = activeSessionIdRef.current || monitoringState.sessionId;
    if (sid) {
      try {
        await updateMonitoringAudio(sid, nextEnabled);
        const latestWarning = latestTelemetryRef.current?.warning;
        if (nextEnabled && latestWarning?.emergency_active && !latestWarning?.acknowledged) {
          const res = startEmergencyAlarmLoop();
          setMonitoringState((prev) => ({ ...prev, audioBlocked: res.blocked }));
        }
      } catch (err) {
        setMonitoringState((prev) => ({ ...prev, error: err.message }));
      }
    }
  }, [monitoringState.sessionId]);

  const enableAudioAlertGesture = useCallback(async () => {
    const unlocked = await unlockAudioAlert();
    let blocked = !unlocked;
    const latestWarning = latestTelemetryRef.current?.warning;

    if (
      unlocked &&
      isStreamingRef.current &&
      audioEnabledRef.current &&
      latestWarning?.emergency_active &&
      latestWarning?.emergency_alarm_active
    ) {
      const res = startEmergencyAlarmLoop();
      blocked = res.blocked;
    }

    setMonitoringState((prev) => ({
      ...prev,
      audioUnlocked: unlocked,
      audioBlocked: blocked,
    }));

    return unlocked;
  }, []);

  const acknowledgeEmergencyAlarm = useCallback(async () => {
    const sid = activeSessionIdRef.current || monitoringState.sessionId;
    // Silence local audio immediately on acknowledgement gesture
    stopEmergencyAlarm();
    stopAllAudioAlerts();

    if (!sid) return null;
    setMonitoringState((prev) => ({ ...prev, ackBusy: true }));
    try {
      const ackRes = await acknowledgeMonitoringAlarm(sid);
      setMonitoringState((prev) => {
        if (!prev.telemetry) {
          return { ...prev, ackBusy: false };
        }
        return {
          ...prev,
          ackBusy: false,
          telemetry: {
            ...prev.telemetry,
            warning: {
              ...prev.telemetry.warning,
              acknowledged: Boolean(ackRes.acknowledged),
              acknowledged_at: ackRes.acknowledged_at ?? null,
              ack_cooldown_seconds:
                ackRes.ack_cooldown_seconds ?? prev.telemetry.warning.ack_cooldown_seconds,
              ack_cooldown_remaining_seconds:
                ackRes.ack_cooldown_remaining_seconds ?? 0,
              emergency_alarm_active: false,
            },
          },
        };
      });
      return ackRes;
    } catch (err) {
      setMonitoringState((prev) => ({
        ...prev,
        ackBusy: false,
        error: err?.message || "Failed to acknowledge alarm.",
      }));
      return null;
    }
  }, [monitoringState.sessionId]);

  const refreshHealth = useCallback(async () => {
    setHealth((prev) => ({ ...prev, loading: true }));
    try {
      const data = await checkHealth();
      setHealth({
        loading: false,
        data,
        error: null,
        lastCheckedAt: new Date().toISOString(),
      });
    } catch (err) {
      setHealth({
        loading: false,
        data: null,
        error: err.message || "Backend unavailable",
        lastCheckedAt: new Date().toISOString(),
      });
    }
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  const planJourneyRoute = useCallback(
    async (originOverride = null, destOverride = null, labelOverrides = null) => {
      const origin = originOverride || journeyForm.origin;
      const destination = destOverride || journeyForm.destination;

      if (!origin || !destination) {
        setRouteState((prev) => ({
          ...prev,
          error: "Select both a valid source location and destination from search results.",
        }));
        return null;
      }

      setRouteState({ loading: true, data: null, error: null });
      setStopsState((prev) => ({
        ...prev,
        loading: false,
        data: null,
        error: null,
        routeSignature: null,
      }));
      try {
        const routeData = await calculateRoute(origin, destination);
        const enrichedRoute = {
          ...routeData,
          originLabel: labelOverrides?.originLabel || journeyForm.sourceQuery || origin.display_name || "Origin",
          destinationLabel:
            labelOverrides?.destinationLabel ||
            journeyForm.destinationQuery ||
            destination.display_name ||
            "Destination",
          plannedAt: new Date().toISOString(),
        };
        setRouteState({ loading: false, data: enrichedRoute, error: null });
        setStopsState((prev) => ({
          ...prev,
          data: null,
          error: null,
          categories: journeyForm.preferredCategories,
          searchRadiusKm: journeyForm.searchRadiusKm,
          routeSignature: buildRouteSignature(enrichedRoute),
        }));
        setRecentJourneys((prev) => [
          {
            id: `${Date.now()}`,
            originLabel: enrichedRoute.originLabel,
            destinationLabel: enrichedRoute.destinationLabel,
            distanceKm: enrichedRoute.distance_km,
            durationMinutes: enrichedRoute.duration_minutes,
            plannedAt: enrichedRoute.plannedAt,
          },
          ...prev.slice(0, 4),
        ]);
        return enrichedRoute;
      } catch (err) {
        setRouteState({
          loading: false,
          data: null,
          error: err.message || "Failed to calculate driving route.",
        });
        return null;
      }
    },
    [journeyForm.origin, journeyForm.destination, journeyForm.sourceQuery, journeyForm.destinationQuery]
  );

  const loadStopsForRoute = useCallback(
    async ({
      routeOverride = null,
      sortBy = stopsState.sortBy,
      categories = stopsState.categories,
      searchRadiusKm = journeyForm.searchRadiusKm,
      currentPosition = null,
    } = {}) => {
      const targetRoute = routeOverride || routeState.data;
      if (!targetRoute?.route_coordinates?.length) {
        setStopsState((prev) => ({
          ...prev,
          error: "Plan a route in Journey Planner first to search stops along the corridor.",
        }));
        return null;
      }

      const nextSig = buildRouteSignature(targetRoute);
      setStopsState((prev) => ({
        ...prev,
        loading: true,
        error: null,
        sortBy,
        categories,
        searchRadiusKm,
        routeSignature: nextSig,
      }));

      try {
        const data = await fetchRecommendedStops({
          routeCoordinates: targetRoute.route_coordinates,
          searchRadiusKm: searchRadiusKm || 3,
          categories,
          currentPosition,
          sortBy,
          limit: 40,
        });
        setStopsState({
          loading: false,
          data,
          error: null,
          sortBy,
          categories,
          searchRadiusKm,
          routeSignature: nextSig,
        });
        return data;
      } catch (err) {
        setStopsState((prev) => ({
          ...prev,
          loading: false,
          data: null,
          error: err.message || "Failed to retrieve nearby stops from Overpass.",
        }));
        return null;
      }
    },
    [routeState.data, journeyForm.searchRadiusKm, stopsState.sortBy, stopsState.categories]
  );

  return (
    <PlatformContext.Provider
      value={{
        health,
        refreshHealth,
        journeyForm,
        setJourneyForm,
        budgetInputs,
        setBudgetInputs,
        recentJourneys,
        routeState,
        planJourneyRoute,
        stopsState,
        setStopsState,
        loadStopsForRoute,
        monitoringState,
        setMonitoringState,
        attachMonitorElements,
        startMonitoring,
        stopMonitoring,
        resetMonitoring,
        toggleMonitoringAudio,
        enableAudioAlertGesture,
        acknowledgeEmergencyAlarm,
        gpsStopsState,
        enableGpsRestStops,
        disableGpsRestStops,
        refreshNearbyStopsNow,
        setGpsSearchRadiusKm,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
}

export function usePlatform() {
  const ctx = useContext(PlatformContext);
  if (!ctx) {
    throw new Error("usePlatform must be used within PlatformProvider");
  }
  return ctx;
}
