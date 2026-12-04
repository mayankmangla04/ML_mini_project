import React, { useState } from "react";
import { NavLink } from "react-router-dom";
import {
  Activity,
  Camera,
  Compass,
  LayoutDashboard,
  MapPin,
  Menu,
  RefreshCw,
  ShieldCheck,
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

export default function DashboardLayout({ children }) {
  const { health, refreshHealth, monitoringState } = usePlatform();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const isBackendOk = health.data?.status === "ok";
  const backendTone = health.loading ? "slate" : isBackendOk ? "green" : "red";
  const backendLabel = health.loading
    ? "Checking API..."
    : isBackendOk
    ? "ML API Online"
    : "API Offline";

  const warningState = monitoringState.telemetry?.warning?.state;
  const driverTone =
    warningState === "WARNING"
      ? "red"
      : warningState === "ADVISORY"
      ? "amber"
      : warningState === "NORMAL"
      ? "green"
      : "slate";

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
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setMobileNavOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? "border border-teal-500/30 bg-teal-500/15 text-teal-300"
                      : "border border-transparent text-slate-300 hover:bg-navy-850 hover:text-slate-100"
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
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
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-800/80 bg-navy-900/90 px-4 py-3 backdrop-blur lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg border border-slate-800 p-2 text-slate-300 hover:bg-navy-800 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Activity className="h-4 w-4 text-teal-400" />
              <span className="hidden sm:inline">Real-Time Driver Fatigue & Route Intelligence</span>
              <span className="sm:hidden font-semibold text-slate-200">DriveGuard AI</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <StatusBadge
              label={
                monitoringState.active
                  ? `Driver: ${warningState || "ACTIVE"}`
                  : "Monitoring Idle"
              }
              tone={driverTone}
              dot
            />
            <span className="hidden sm:inline-flex">
              <StatusBadge label={backendLabel} tone={backendTone} dot />
            </span>
          </div>
        </header>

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
