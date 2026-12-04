import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Compass,
  ExternalLink,
  Loader2,
  LocateFixed,
  LocateOff,
  Map as MapIcon,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import RouteMapPreview from "./RouteMapPreview";
import StatusBadge from "./StatusBadge";
import { formatDistanceKm } from "../utils/formatters";
import { evaluateGpsQuality, prioritizeNearbyStops } from "../utils/gpsStops";

const GPS_RADIUS_OPTIONS = [3, 5, 10, 15];

export default function NearbySafeStopsPanel({ warningLevel = "NORMAL" }) {
  const {
    gpsStopsState,
    enableGpsRestStops,
    disableGpsRestStops,
    refreshNearbyStopsNow,
    setGpsSearchRadiusKm,
  } = usePlatform();

  const [focusedStopId, setFocusedStopId] = useState(null);
  const [normalMapExpanded, setNormalMapExpanded] = useState(false);

  const isCritical = warningLevel === "CRITICAL" || warningLevel === "WARNING";
  const isAdvisory = warningLevel === "ADVISORY";

  const gpsQuality = useMemo(
    () => evaluateGpsQuality(gpsStopsState.position),
    [gpsStopsState.position]
  );

  const prioritizedStops = useMemo(
    () => prioritizeNearbyStops(gpsStopsState.data?.places || [], warningLevel),
    [gpsStopsState.data?.places, warningLevel]
  );

  const visibleStops = prioritizedStops.slice(0, isCritical ? 4 : isAdvisory ? 3 : 2);
  const showMap =
    Boolean(gpsStopsState.position) && (isCritical || isAdvisory || normalMapExpanded);

  const containerStyle = isCritical
    ? "border-2 border-rose-500/80 bg-rose-950/40 shadow-lg shadow-rose-950/50"
    : isAdvisory
    ? "border border-amber-500/50 bg-amber-950/25"
    : "border border-slate-800 bg-navy-900/90";

  return (
    <section
      aria-label="Automatic GPS Nearby Rest Stops"
      className={`rounded-xl p-4 sm:p-5 ${containerStyle}`}
    >
      {/* Header Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
              isCritical
                ? "border-rose-400/70 bg-rose-600 text-white"
                : isAdvisory
                ? "border-amber-400/50 bg-amber-500/20 text-amber-300"
                : "border-slate-700 bg-navy-950 text-teal-400"
            }`}
          >
            {isCritical ? (
              <ShieldAlert className="h-5 w-5" />
            ) : isAdvisory ? (
              <AlertTriangle className="h-5 w-5" />
            ) : (
              <LocateFixed className="h-5 w-5" />
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold tracking-tight text-slate-100 sm:text-base">
                {isCritical
                  ? "Nearest Safe Stopping Locations (GPS)"
                  : isAdvisory
                  ? "Fatigue Advisory — Nearby Safe Rest Stops"
                  : "Nearby Safe Stops (Opt-In GPS)"}
              </h2>
              <StatusBadge
                label={
                  gpsStopsState.optIn
                    ? gpsStopsState.position
                      ? "GPS ACTIVE"
                      : "LOCATING..."
                    : "GPS OFF"
                }
                tone={
                  isCritical
                    ? "red"
                    : gpsStopsState.position
                    ? "teal"
                    : gpsStopsState.optIn
                    ? "amber"
                    : "slate"
                }
                dot={gpsStopsState.optIn}
              />
            </div>

            <p className="mt-1 text-xs text-slate-300">
              {isCritical
                ? "Consider pulling over at the nearest safe, designated rest area, fuel station, or parking facility when road conditions allow. Do not stop abruptly in traffic."
                : isAdvisory
                ? "Early fatigue indicators detected. Consider taking a break at a suitable stop below if drowsiness persists."
                : "Optional browser GPS lookup for nearby OpenStreetMap-listed rest areas, parking, and fuel stops."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!gpsStopsState.optIn ? (
            <button
              type="button"
              onClick={enableGpsRestStops}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                isCritical
                  ? "bg-white text-rose-950 hover:bg-rose-100"
                  : isAdvisory
                  ? "bg-amber-400 text-navy-950 hover:bg-amber-300"
                  : "bg-teal-500 text-navy-950 hover:bg-teal-400"
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5" />
              Enable Live GPS Rest Stops
            </button>
          ) : (
            <>
              <select
                aria-label="Nearby rest stop search radius"
                value={gpsStopsState.searchRadiusKm}
                onChange={(e) => setGpsSearchRadiusKm(Number(e.target.value))}
                className="rounded-lg border border-slate-700 bg-navy-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                {GPS_RADIUS_OPTIONS.map((r) => (
                  <option key={r} value={r}>
                    {r} km
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={refreshNearbyStopsNow}
                disabled={gpsStopsState.loading || !gpsStopsState.position}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-200 disabled:opacity-50"
              >
                {gpsStopsState.loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-400" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 text-teal-400" />
                )}
                Refresh
              </button>

              {!isCritical && !isAdvisory && gpsStopsState.position && (
                <button
                  type="button"
                  onClick={() => setNormalMapExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-teal-500/40"
                >
                  <MapIcon className="h-3.5 w-3.5 text-teal-400" />
                  {normalMapExpanded ? "Hide Map" : "Show Map"}
                </button>
              )}

              <button
                type="button"
                onClick={disableGpsRestStops}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-rose-500/40 hover:text-rose-200"
              >
                <LocateOff className="h-3.5 w-3.5" />
                Disable GPS
              </button>
            </>
          )}
        </div>
      </div>

      {/* Explicit Opt-In Privacy Note */}
      {!gpsStopsState.optIn && (
        <div className="mt-3 flex flex-col gap-2 rounded-lg border border-slate-800/90 bg-navy-950/60 px-3 py-2.5 text-[11px] text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <span>
            Location is strictly opt-in, stays in browser memory only during this session, stops when monitoring ends, and is never stored persistently.
          </span>
          <Link
            to="/stops"
            className="inline-flex shrink-0 items-center gap-1 font-medium text-teal-300 hover:text-teal-200"
          >
            <Compass className="h-3.5 w-3.5" />
            Manual Rest Stops
          </Link>
        </div>
      )}

      {/* Geolocation Error Banner (Permission denied / unavailable / timeout) */}
      {gpsStopsState.error && (
        <div className="mt-3 flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2.5 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <span>{gpsStopsState.error}</span>
          <Link
            to="/journey"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-400/50 bg-navy-950/70 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-navy-900"
          >
            Open Manual Journey Planner
          </Link>
        </div>
      )}

      {/* GPS Quality / Coordinates Readout */}
      {gpsStopsState.optIn && gpsStopsState.position && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
          <span className="rounded bg-navy-950/80 px-2 py-0.5 font-mono text-sky-300">
            GPS: {gpsStopsState.position.lat.toFixed(4)}, {gpsStopsState.position.lon.toFixed(4)}
          </span>
          {gpsQuality.accuracyMeters != null && (
            <StatusBadge
              label={
                gpsQuality.isPoorAccuracy
                  ? `Low GPS Accuracy (±${gpsQuality.accuracyMeters}m)`
                  : `Accuracy ±${gpsQuality.accuracyMeters}m`
              }
              tone={gpsQuality.isPoorAccuracy ? "amber" : "slate"}
            />
          )}
          {gpsQuality.isStale && (
            <StatusBadge label={`Stale GPS (${gpsQuality.ageSeconds}s old)`} tone="amber" />
          )}
          <span className="text-slate-400">
            Data source: OpenStreetMap Overpass (unverified real-time availability)
          </span>
        </div>
      )}

      {/* Network / Overpass Query Error */}
      {gpsStopsState.stopsError && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-100">
          <span>{gpsStopsState.stopsError}</span>
          <button
            type="button"
            onClick={refreshNearbyStopsNow}
            disabled={gpsStopsState.loading}
            className="inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-900/60 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </div>
      )}

      {/* Active Nearby Safe Stops List & Map */}
      {gpsStopsState.optIn && (gpsStopsState.loading || gpsStopsState.data) && (
        <div className={`mt-4 grid grid-cols-1 gap-4 ${showMap ? "lg:grid-cols-12" : ""}`}>
          <div className={`space-y-2.5 ${showMap ? "lg:col-span-6" : ""}`}>
            {gpsStopsState.loading && !gpsStopsState.data && (
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-navy-950/60 px-3 py-4 text-xs text-slate-300">
                <Loader2 className="h-4 w-4 animate-spin text-teal-400" />
                Searching OpenStreetMap for nearby rest areas, parking, fuel stations, and facilities...
              </div>
            )}

            {gpsStopsState.data && visibleStops.length === 0 && (
              <div className="rounded-lg border border-slate-800 bg-navy-950/60 p-3 text-xs text-slate-300">
                No OpenStreetMap-listed rest stops found within {gpsStopsState.searchRadiusKm} km of your current coordinates. Try widening the radius or using{" "}
                <Link to="/journey" className="font-semibold text-teal-300 underline">
                  Journey Planner
                </Link>
                .
              </div>
            )}

            {visibleStops.map((stop, idx) => (
              <div
                key={stop.id}
                className={`rounded-lg border p-3 transition ${
                  isCritical && idx === 0
                    ? "border-rose-400/70 bg-rose-950/60"
                    : focusedStopId === stop.id
                    ? "border-teal-500/60 bg-navy-850"
                    : "border-slate-800 bg-navy-950/70"
                }`}
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {isCritical && idx === 0 && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                          Nearest Safe Option
                        </span>
                      )}
                      <span className="truncate text-sm font-semibold text-slate-100">
                        {stop.name}
                      </span>
                      <StatusBadge label={stop.category_label} tone="teal" />
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      <span className="font-mono font-semibold text-sky-300">
                        {formatDistanceKm(stop.distance_from_current_km)} away
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {stop.source_label || "OpenStreetMap-listed"}
                      </span>
                      {stop.opening_hours && (
                        <span className="text-[11px] text-slate-300">Hours: {stop.opening_hours}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {showMap && (
                      <button
                        type="button"
                        onClick={() => setFocusedStopId(stop.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-navy-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-teal-500/40"
                      >
                        <MapPin className="h-3 w-3 text-teal-400" />
                        Map
                      </button>
                    )}
                    <a
                      href={stop.navigation_url}
                      target="_blank"
                      rel="noreferrer"
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition ${
                        isCritical
                          ? "bg-white text-rose-950 hover:bg-rose-100"
                          : "border border-teal-500/40 bg-teal-500/15 text-teal-200 hover:bg-teal-500/25"
                      }`}
                    >
                      <Navigation className="h-3 w-3" />
                      Directions
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {showMap && (
            <div className="lg:col-span-6">
              <RouteMapPreview
                currentPosition={gpsStopsState.position}
                stops={prioritizedStops.slice(0, 12)}
                focusedStopId={focusedStopId}
                heightClass={isCritical ? "h-72" : "h-64"}
                showLegend={true}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
