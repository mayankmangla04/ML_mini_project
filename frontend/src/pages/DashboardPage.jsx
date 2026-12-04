import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  Camera,
  Compass,
  Clock,
  Fuel,
  Loader2,
  MapPin,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import LocationSearchInput from "../components/LocationSearchInput";
import MetricCard from "../components/MetricCard";
import StatusBadge from "../components/StatusBadge";
import EmptyState from "../components/EmptyState";
import {
  buildRouteSignature,
  calculateEstimatedFuelCost,
  formatCurrency,
  formatDistanceKm,
  formatDurationMinutes,
} from "../utils/formatters";

export default function DashboardPage() {
  const navigate = useNavigate();
  const {
    health,
    journeyForm,
    setJourneyForm,
    routeState,
    planJourneyRoute,
    recentJourneys,
    stopsState,
    budgetInputs,
    monitoringState,
    gpsStopsState,
  } = usePlatform();

  const [quickError, setQuickError] = useState(null);

  const estimatedFuel = calculateEstimatedFuelCost(
    routeState.data?.distance_km,
    journeyForm.mileage,
    journeyForm.fuelPrice
  );

  const totalEstimatedBudget =
    (estimatedFuel || 0) +
    Number(budgetInputs.foodEstimated || 0) +
    Number(budgetInputs.hotelEstimated || 0) +
    Number(budgetInputs.miscEstimated || 0);

  const remainingBudget = Number(journeyForm.totalBudget || 0) - totalEstimatedBudget;

  const handleQuickPlan = async (e) => {
    e.preventDefault();
    setQuickError(null);
    if (!journeyForm.origin || !journeyForm.destination) {
      setQuickError("Search and select both a source and destination from the dropdown.");
      return;
    }
    const route = await planJourneyRoute();
    if (route) {
      navigate("/journey");
    }
  };

  const telemetry = monitoringState.telemetry;
  const warning = telemetry?.warning;
  const isCritical = Boolean(
    monitoringState.active &&
      (warning?.emergency_active || warning?.severity === "CRITICAL")
  );
  const warningState = isCritical ? "CRITICAL" : warning?.state || "IDLE";
  const currentRouteSig = buildRouteSignature(routeState.data);
  const activeStops =
    stopsState.data && stopsState.routeSignature === currentRouteSig ? stopsState.data : null;
  const nearestGpsStop = gpsStopsState.data?.places?.[0] || null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Driver Safety Command Center
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Real-time fatigue detection, route intelligence, and roadside safety planning.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/monitoring"
            className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-navy-950 transition hover:bg-teal-400"
          >
            <Camera className="h-4 w-4" />
            Open Live Monitoring
          </Link>
          <Link
            to="/journey"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-navy-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-navy-850"
          >
            <Compass className="h-4 w-4 text-teal-400" />
            Plan Full Journey
          </Link>
        </div>
      </div>

      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Monitoring Status"
          value={monitoringState.active ? warningState : "Idle"}
          subtext={
            monitoringState.active
              ? warning?.emergency_reason || warning?.reason || "Session active"
              : "Start camera on Live Monitoring to stream frames"
          }
          icon={Camera}
          badgeLabel={isCritical ? "CRITICAL" : monitoringState.active ? "LIVE" : "STANDBY"}
          badgeTone={isCritical ? "red" : monitoringState.active ? "teal" : "slate"}
          mono={false}
        />

        <MetricCard
          label="Active Route"
          value={routeState.data ? formatDistanceKm(routeState.data.distance_km) : "No Route"}
          subtext={
            routeState.data
              ? `Est. ${formatDurationMinutes(routeState.data.duration_minutes)} (OSRM)`
              : "Plan a route below or in Journey Planner"
          }
          icon={Compass}
          badgeLabel={routeState.data ? "LIVE OSRM" : "EMPTY"}
          badgeTone={routeState.data ? "green" : "slate"}
        />

        <MetricCard
          label="Recommended Stops"
          value={activeStops ? String(activeStops.count) : "0"}
          subtext={
            activeStops
              ? `${activeStops.total_found} POIs found within ${activeStops.search_radius_km} km`
              : "Run corridor search on Smart Rest Stops"
          }
          icon={MapPin}
          badgeLabel={activeStops ? "OVERPASS" : "NOT QUERIED"}
          badgeTone={activeStops ? "teal" : "slate"}
        />

        <MetricCard
          label="Est. Remaining Budget"
          value={formatCurrency(remainingBudget)}
          subtext={`Total budget ${formatCurrency(journeyForm.totalBudget)} | Est. spend ${formatCurrency(totalEstimatedBudget)}`}
          icon={Wallet}
          badgeLabel="CALCULATED"
          badgeTone={remainingBudget >= 0 ? "amber" : "red"}
        />
      </div>

      {/* Quick Journey Planner + Monitoring & Model Status */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Quick Journey Planning Form */}
        <section className="rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Quick Journey Planner</h2>
              <p className="text-xs text-slate-400">
                Search real places via Nominatim and calculate a route via OSRM.
              </p>
            </div>
            <StatusBadge label="LIVE GEO API" tone="teal" />
          </div>

          <form onSubmit={handleQuickPlan} className="mt-4 space-y-4">
            <LocationSearchInput
              label="Source Location"
              placeholder="e.g., Mathura, India"
              value={journeyForm.sourceQuery}
              selectedLocation={journeyForm.origin}
              onQueryChange={(val) => setJourneyForm((p) => ({ ...p, sourceQuery: val }))}
              onSelectLocation={(loc) => setJourneyForm((p) => ({ ...p, origin: loc }))}
            />

            <LocationSearchInput
              label="Destination Location"
              placeholder="e.g., New Delhi, India"
              value={journeyForm.destinationQuery}
              selectedLocation={journeyForm.destination}
              onQueryChange={(val) => setJourneyForm((p) => ({ ...p, destinationQuery: val }))}
              onSelectLocation={(loc) => setJourneyForm((p) => ({ ...p, destination: loc }))}
            />

            {(quickError || routeState.error) && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                {quickError || routeState.error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs text-slate-400">
                Budget: <strong className="text-slate-200">{formatCurrency(journeyForm.totalBudget)}</strong>{" "}
                | Radius: <strong className="text-slate-200">{journeyForm.searchRadiusKm} km</strong>
              </span>
              <button
                type="submit"
                disabled={routeState.loading}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-navy-950 transition hover:bg-teal-400 disabled:opacity-60"
              >
                {routeState.loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Compass className="h-4 w-4" />
                )}
                Calculate Route
              </button>
            </div>
          </form>
        </section>

        {/* Monitoring & Safety Baseline Card */}
        <section className="flex flex-col justify-between rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-100">Safety System & ML Status</h2>
              <StatusBadge
                label={health.data?.status === "ok" ? "MODEL READY" : "CHECK BACKEND"}
                tone={health.data?.status === "ok" ? "green" : "amber"}
              />
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Backed by your MediaPipe FaceLandmarker + Random Forest classifier.
            </p>

            <div className="mt-4 space-y-2.5">
              <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-navy-950/70 px-3 py-2.5 text-xs">
                <span className="text-slate-400">Driver Prediction</span>
                <span className="font-mono font-medium text-slate-100">
                  {telemetry?.prediction?.is_available
                    ? `${telemetry.prediction.predicted_label} (${telemetry.prediction.confidence}%)`
                    : "Awaiting live frame"}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-navy-950/70 px-3 py-2.5 text-xs">
                <span className="text-slate-400">PERCLOS (60s Window)</span>
                <span className="font-mono font-medium text-slate-100">
                  {telemetry?.temporal?.is_valid ? `${telemetry.temporal.perclos}%` : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-navy-950/70 px-3 py-2.5 text-xs">
                <span className="text-slate-400">ML Self-Test Status</span>
                <span className="font-mono font-medium text-teal-300">
                  {health.data?.model_compatibility?.self_test_passed
                    ? "Verified (Drowsy / Not Drowsy)"
                    : health.loading
                    ? "Checking..."
                    : "Unavailable"}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-navy-950/70 px-3 py-2.5 text-xs">
                <span className="text-slate-400">GPS Rest Stop Watch</span>
                <span className="font-mono font-medium text-slate-200">
                  {gpsStopsState.optIn
                    ? nearestGpsStop
                      ? `${nearestGpsStop.name} (${formatDistanceKm(nearestGpsStop.distance_from_current_km)})`
                      : gpsStopsState.position
                      ? "Searching nearby..."
                      : "Waiting for GPS fix"
                    : "Opt-in on Live Monitor"}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between border-t border-slate-800 pt-3">
            <span className="text-[11px] text-slate-400">
              No synthetic fatigue scores are generated when camera is idle.
            </span>
            <Link
              to="/monitoring"
              className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-teal-300 hover:text-teal-200"
            >
              Monitor <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      </div>

      {/* Recent Journeys & Safety Statistics (Honest Labeling) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-100">Recent Planned Journeys</h2>
            <StatusBadge
              label={recentJourneys.length > 0 ? `${recentJourneys.length} SAVED` : "EMPTY"}
              tone="slate"
            />
          </div>

          {recentJourneys.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="No journeys planned yet"
                description="Calculate a real route above or in Journey Planner to populate your recent trip history."
              />
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              {recentJourneys.map((trip) => (
                <div
                  key={trip.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-navy-950/60 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-slate-100">
                      {trip.originLabel} → {trip.destinationLabel}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                      <Clock className="h-3 w-3" />
                      <span>{new Date(trip.plannedAt).toLocaleString()}</span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono text-xs text-teal-300">
                    <div>{formatDistanceKm(trip.distanceKm)}</div>
                    <div className="text-[11px] text-slate-400">
                      {formatDurationMinutes(trip.durationMinutes)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-6">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Safety & Feature Overview</h2>
              <p className="text-xs text-slate-400">
                Live thresholds from project configuration (or active session telemetry).
              </p>
            </div>
            <StatusBadge label="DEMO / CONFIG REFERENCE" tone="amber" />
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border border-slate-800 bg-navy-950/60 p-3">
              <div className="flex items-center gap-1.5 text-slate-400">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                EAR Closure Threshold
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-100">&lt; 0.21</div>
              <div className="mt-0.5 text-[11px] text-slate-500">config/settings.py</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-navy-950/60 p-3">
              <div className="flex items-center gap-1.5 text-slate-400">
                <Activity className="h-3.5 w-3.5 text-teal-400" />
                PERCLOS Warning
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-100">&ge; 35.0%</div>
              <div className="mt-0.5 text-[11px] text-slate-500">60s rolling window</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-navy-950/60 p-3">
              <div className="flex items-center gap-1.5 text-slate-400">
                <Fuel className="h-3.5 w-3.5 text-sky-400" />
                Est. Fuel Cost
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-100">
                {estimatedFuel != null ? formatCurrency(estimatedFuel) : "Plan route"}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">Based on OSRM km & mileage</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-navy-950/60 p-3">
              <div className="flex items-center gap-1.5 text-slate-400">
                <Clock className="h-3.5 w-3.5 text-rose-400" />
                Audio Cooldown
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-100">4.0s</div>
              <div className="mt-0.5 text-[11px] text-slate-500">WarningManager rule</div>
            </div>
          </div>

          {/* Quick Navigation Grid */}
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-slate-800 pt-3 sm:grid-cols-4">
            <Link
              to="/journey"
              className="rounded-lg border border-slate-800 bg-navy-950/60 px-3 py-2 text-center text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-300"
            >
              Journey
            </Link>
            <Link
              to="/monitoring"
              className="rounded-lg border border-slate-800 bg-navy-950/60 px-3 py-2 text-center text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-300"
            >
              Monitor
            </Link>
            <Link
              to="/stops"
              className="rounded-lg border border-slate-800 bg-navy-950/60 px-3 py-2 text-center text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-300"
            >
              Rest Stops
            </Link>
            <Link
              to="/budget"
              className="rounded-lg border border-slate-800 bg-navy-950/60 px-3 py-2 text-center text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-300"
            >
              Budget
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
