import React, { useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  Activity,
  BellOff,
  Camera,
  Compass,
  LayoutDashboard,
  MapPin,
  Menu,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Volume2,
  Wallet,
  X,
} from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import StatusBadge from "../components/StatusBadge";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/journey", label: "Journey Planner", icon: Compass },
  { to: "/monitoring", label: "Live Monitoring", icon: Camera },
  { to: "/stops", label: "Smart Rest Stops", icon: MapPin },
  { to: "/budget", label: "Budget Planner", icon: Wallet },
];

function formatWarningTime(epochSec) {
  if (!epochSec) return "Unavailable";
  try {
    return new Date(epochSec * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "Unavailable";
  }
}

export default function DashboardLayout({ children }) {
  const location = useLocation();
  const {
    health,
    refreshHealth,
    monitoringState,
    acknowledgeEmergencyAlarm,
    enableAudioAlertGesture,
  } = usePlatform();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const isBackendOk = health.data?.status === "ok";
  const backendTone = health.loading ? "slate" : isBackendOk ? "green" : "red";
  const backendLabel = health.loading
    ? "Checking API..."
    : isBackendOk
    ? "ML API Online"
    : "API Offline";

  const telemetry = monitoringState.telemetry;
  const warning = telemetry?.warning;
  const warningState = warning?.state;
  const isCritical = Boolean(
    monitoringState.active &&
      (warning?.emergency_active || warning?.severity === "CRITICAL")
  );

  const driverTone = isCritical
    ? "red"
    : warningState === "WARNING"
    ? "red"
    : warningState === "ADVISORY"
    ? "amber"
    : warningState === "NORMAL"
    ? "green"
    : "slate";

  const drowsyProbText =
    telemetry?.prediction?.is_available &&
    telemetry?.prediction?.probabilities?.Drowsy != null
      ? `${telemetry.prediction.probabilities.Drowsy}%`
      : "Unavailable";

  const perclosText =
    telemetry?.temporal?.is_valid && telemetry?.temporal?.perclos != null
      ? `${telemetry.temporal.perclos}%`
      : "Unavailable";

  const emergencyTimestampText = formatWarningTime(
    warning?.emergency_started_at || telemetry?.timestamp
  );

  const effectiveDriverStatusLabel = isCritical
    ? "CRITICAL: HIGH DROWSINESS"
    : monitoringState.active
    ? `Driver: ${warningState || "ACTIVE"}`
    : "Monitoring Idle";

  const SidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="flex items-center gap-3 border-b border-slate-800/80 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-teal-500/40 bg-teal-500/10">
            <ShieldCheck className="h-5 w-5 text-teal-400" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-slate-100">DriveGuard AI</div>
            <div className="text-[11px] text-slate-400">Driver Safety Platform</div>
          </div>
        </div>

        <nav className="mt-4 space-y-1 px-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isMonitorNav = item.to === "/monitoring";
            const alertHighlight = isMonitorNav && isCritical;

            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setMobileNavOpen(false)}
                className={({ isActive }) =>
                  `flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                    alertHighlight
                      ? "border border-rose-500/80 bg-rose-600/25 text-rose-100 shadow-sm shadow-rose-950/60"
                      : isActive
                      ? "border border-teal-500/30 bg-teal-500/15 text-teal-300"
                      : "border border-transparent text-slate-300 hover:bg-navy-850 hover:text-slate-100"
                  }`
                }
              >
                <span className="flex items-center gap-3">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${alertHighlight ? "text-rose-300" : ""}`}
                  />
                  <span>{item.label}</span>
                </span>
                {alertHighlight && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                    <span className="h-1.5 w-1.5 animate-ping rounded-full bg-white" />
                    ALERT
                  </span>
                )}
              </NavLink>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-800/80 p-4">
        <div className="rounded-lg border border-slate-800 bg-navy-950/70 p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Backend Health
            </span>
            <button
              type="button"
              onClick={refreshHealth}
              title="Refresh backend health"
              className="text-slate-400 hover:text-teal-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${health.loading ? "animate-spin" : ""}`} />
            </button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <StatusBadge label={backendLabel} tone={backendTone} dot />
          </div>
          {health.data?.model_compatibility && (
            <p className="mt-2 font-mono text-[11px] text-slate-400">
              RF Model: {health.data.model_compatibility.model_loaded ? "Loaded" : "Missing"} |{" "}
              sklearn {health.data.model_compatibility.sklearn_runtime_version}
            </p>
          )}
          {health.error && <p className="mt-2 text-[11px] text-rose-300">{health.error}</p>}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-navy-950 text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-800/80 bg-navy-900 lg:block">
        {SidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-64 border-r border-slate-800 bg-navy-900">
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation"
              className="absolute right-3 top-4 rounded-md p-1 text-slate-400 hover:text-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
            {SidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className={`sticky top-0 z-20 flex items-center justify-between border-b px-4 py-3 backdrop-blur lg:px-6 ${
            isCritical
              ? "border-rose-500/60 bg-rose-950/85"
              : "border-slate-800/80 bg-navy-900/90"
          }`}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className={`rounded-lg border p-2 hover:bg-navy-800 lg:hidden ${
                isCritical
                  ? "border-rose-400/60 bg-rose-900/60 text-rose-100"
                  : "border-slate-800 text-slate-300"
              }`}
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Activity className={`h-4 w-4 ${isCritical ? "text-rose-400" : "text-teal-400"}`} />
              <span className="hidden sm:inline">Real-Time Driver Fatigue & Route Intelligence</span>
              <span className="sm:hidden font-semibold text-slate-200">DriveGuard AI</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <StatusBadge
              label={effectiveDriverStatusLabel}
              tone={driverTone}
              dot
            />
            <span className="hidden sm:inline-flex">
              <StatusBadge label={backendLabel} tone={backendTone} dot />
            </span>
          </div>
        </header>

        {/* Dashboard-Wide Persistent Emergency Banner across all routes */}
        {isCritical && (
          <div
            role="alert"
            aria-live="assertive"
            className="border-b-2 border-rose-500 bg-rose-950/95 px-4 py-3 text-rose-50 shadow-lg shadow-rose-950/60 lg:px-6"
          >
            <div className="mx-auto flex max-w-7xl flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-rose-400 bg-rose-600 text-white">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold uppercase tracking-wide text-white">
                      HIGH DROWSINESS DETECTED — STOP DRIVING SAFELY
                    </span>
                    <span className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                      {warning?.acknowledged
                        ? `ALARM SILENCED (${warning.ack_cooldown_remaining_seconds}s)`
                        : "EMERGENCY ACTIVE"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-rose-100">
                    Pull over at the nearest safe, designated stopping location. Reason:{" "}
                    <strong>{warning?.emergency_reason || warning?.reason}</strong>
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-rose-200/90">
                    Drowsiness Prob: {drowsyProbText} | PERCLOS: {perclosText} | Triggered:{" "}
                    {emergencyTimestampText}
                    {warning?.recovery_in_progress
                      ? ` | Recovery Gate: ${warning.recovery_elapsed_seconds}s / ${warning.recovery_required_seconds}s`
                      : ""}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {monitoringState.audioEnabled && monitoringState.audioBlocked && (
                  <button
                    type="button"
                    onClick={enableAudioAlertGesture}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/60 bg-amber-500 px-3 py-1.5 text-xs font-semibold text-navy-950 transition hover:bg-amber-400"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    Enable Audio
                  </button>
                )}

                {!warning?.acknowledged ? (
                  <button
                    type="button"
                    onClick={acknowledgeEmergencyAlarm}
                    disabled={monitoringState.ackBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/40 bg-white px-3 py-1.5 text-xs font-bold text-rose-950 transition hover:bg-rose-100 disabled:opacity-60"
                  >
                    <BellOff className="h-3.5 w-3.5" />
                    Acknowledge Alarm
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/50 bg-rose-900/70 px-3 py-1.5 text-xs font-semibold text-rose-100">
                    <BellOff className="h-3.5 w-3.5" />
                    Silenced ({warning.ack_cooldown_remaining_seconds}s)
                  </span>
                )}

                <Link
                  to="/stops"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/60 bg-rose-800/70 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700"
                >
                  <MapPin className="h-3.5 w-3.5" />
                  Nearest Stops
                </Link>

                {location.pathname !== "/monitoring" && (
                  <Link
                    to="/monitoring"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/60 bg-navy-950/60 px-3 py-1.5 text-xs font-semibold text-rose-100 transition hover:bg-navy-900"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Monitor
                  </Link>
                )}
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6">
          <div className="mx-auto max-w-7xl">{children}</div>
        </main>

        <footer className="border-t border-slate-800/80 bg-navy-900/60 px-4 py-3 text-center text-[11px] text-slate-500 lg:px-6">
          Educational prototype (MediaPipe + Random Forest + OpenStreetMap) — not a certified driver-safety or ADAS device.
        </footer>
      </div>
    </div>
  );
}
