import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, Compass, Fuel, Loader2, MapPin, Navigation } from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import LocationSearchInput from "../components/LocationSearchInput";
import MetricCard from "../components/MetricCard";
import RouteMapPreview from "../components/RouteMapPreview";
import StatusBadge from "../components/StatusBadge";
import EmptyState from "../components/EmptyState";
import {
  STOP_CATEGORY_OPTIONS,
  buildRouteSignature,
  calculateEstimatedFuelCost,
  formatCurrency,
  formatDistanceKm,
  formatDurationMinutes,
} from "../utils/formatters";

const VEHICLE_TYPES = ["Car / Sedan", "SUV / Crossover", "Hatchback", "Motorcycle", "Commercial / Van"];
const FUEL_TYPES = ["Petrol", "Diesel", "CNG", "Electric (kWh)"];

export default function JourneyPlannerPage() {
  const navigate = useNavigate();
  const {
    journeyForm,
    setJourneyForm,
    routeState,
    planJourneyRoute,
    loadStopsForRoute,
    stopsState,
  } = usePlatform();

  const [formError, setFormError] = useState(null);

  const toggleCategory = (catId) => {
    setJourneyForm((prev) => {
      const exists = prev.preferredCategories.includes(catId);
      const next = exists
        ? prev.preferredCategories.filter((c) => c !== catId)
        : [...prev.preferredCategories, catId];
      return { ...prev, preferredCategories: next };
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);

    if (!journeyForm.origin || !journeyForm.destination) {
      setFormError("Please search and select both a Source Location and a Destination Location.");
      return;
    }

    if (journeyForm.preferredCategories.length === 0) {
      setFormError("Select at least one preferred stop category.");
      return;
    }

    if (!Number.isFinite(Number(journeyForm.mileage)) || Number(journeyForm.mileage) <= 0) {
      setFormError("Vehicle mileage must be greater than 0.");
      return;
    }

    if (!Number.isFinite(Number(journeyForm.fuelPrice)) || Number(journeyForm.fuelPrice) < 0) {
      setFormError("Fuel price cannot be negative.");
      return;
    }

    if (
      !Number.isFinite(Number(journeyForm.searchRadiusKm)) ||
      Number(journeyForm.searchRadiusKm) < 0.5 ||
      Number(journeyForm.searchRadiusKm) > 25
    ) {
      setFormError("Search radius must be between 0.5 km and 25 km.");
      return;
    }

    await planJourneyRoute();
  };

  const currentRouteSig = buildRouteSignature(routeState.data);
  const routeStops =
    stopsState.data && stopsState.routeSignature === currentRouteSig ? stopsState.data.places : [];

  const handleFindStops = async () => {
    await loadStopsForRoute({
      categories: journeyForm.preferredCategories,
      sortBy: stopsState.sortBy,
    });
    navigate("/stops");
  };

  const estimatedFuel = calculateEstimatedFuelCost(
    routeState.data?.distance_km,
    journeyForm.mileage,
    journeyForm.fuelPrice
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Journey Planner
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Geocode real locations, compute OSRM driving routes, and configure vehicle parameters.
          </p>
        </div>
        <StatusBadge label="NOMINATIM + OSRM" tone="teal" />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Form Card */}
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-5"
        >
          <LocationSearchInput
            label="Source Location"
            placeholder="Search origin (e.g., Mathura, India)"
            value={journeyForm.sourceQuery}
            selectedLocation={journeyForm.origin}
            onQueryChange={(val) => setJourneyForm((p) => ({ ...p, sourceQuery: val }))}
            onSelectLocation={(loc) => setJourneyForm((p) => ({ ...p, origin: loc }))}
          />

          <LocationSearchInput
            label="Destination Location"
            placeholder="Search destination (e.g., New Delhi, India)"
            value={journeyForm.destinationQuery}
            selectedLocation={journeyForm.destination}
            onQueryChange={(val) => setJourneyForm((p) => ({ ...p, destinationQuery: val }))}
            onSelectLocation={(loc) => setJourneyForm((p) => ({ ...p, destination: loc }))}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                Total Travel Budget (₹)
              </label>
              <input
                type="number"
                min="0"
                step="50"
                value={journeyForm.totalBudget}
                onChange={(e) => setJourneyForm((p) => ({ ...p, totalBudget: Number(e.target.value) }))}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                Search Radius (km)
              </label>
              <input
                type="number"
                min="0.5"
                max="25"
                step="0.5"
                value={journeyForm.searchRadiusKm}
                onChange={(e) =>
                  setJourneyForm((p) => ({ ...p, searchRadiusKm: Number(e.target.value) }))
                }
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                Vehicle Type
              </label>
              <select
                value={journeyForm.vehicleType}
                onChange={(e) => setJourneyForm((p) => ({ ...p, vehicleType: e.target.value }))}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                {VEHICLE_TYPES.map((vt) => (
                  <option key={vt} value={vt}>
                    {vt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                Fuel Type
              </label>
              <select
                value={journeyForm.fuelType}
                onChange={(e) => setJourneyForm((p) => ({ ...p, fuelType: e.target.value }))}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                {FUEL_TYPES.map((ft) => (
                  <option key={ft} value={ft}>
                    {ft}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                Mileage (km / unit)
              </label>
              <input
                type="number"
                min="1"
                step="0.5"
                value={journeyForm.mileage}
                onChange={(e) => setJourneyForm((p) => ({ ...p, mileage: Number(e.target.value) }))}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                Fuel Price (₹ / unit)
              </label>
              <input
                type="number"
                min="0"
                step="0.5"
                value={journeyForm.fuelPrice}
                onChange={(e) => setJourneyForm((p) => ({ ...p, fuelPrice: Number(e.target.value) }))}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium uppercase tracking-wider text-slate-300">
              Preferred Stop Categories
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              {STOP_CATEGORY_OPTIONS.map((cat) => {
                const active = journeyForm.preferredCategories.includes(cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => toggleCategory(cat.id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      active
                        ? "border-teal-500/50 bg-teal-500/15 text-teal-200"
                        : "border-slate-700 bg-navy-950 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>
          </div>

          {(formError || routeState.error) && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
              {formError || routeState.error}
            </div>
          )}

          <button
            type="submit"
            disabled={routeState.loading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-teal-500 px-4 py-2.5 text-sm font-semibold text-navy-950 transition hover:bg-teal-400 disabled:opacity-60"
          >
            {routeState.loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Navigation className="h-4 w-4" />
            )}
            Calculate Driving Route
          </button>
        </form>

        {/* Route Summary + Map */}
        <div className="space-y-4 lg:col-span-7">
          {routeState.data ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <MetricCard
                  label="Route Distance"
                  value={formatDistanceKm(routeState.data.distance_km)}
                  subtext={`${routeState.data.waypoint_count} OSRM waypoints`}
                  icon={Compass}
                  badgeLabel="LIVE OSRM"
                  badgeTone="green"
                />
                <MetricCard
                  label="Estimated Duration"
                  value={formatDurationMinutes(routeState.data.duration_minutes)}
                  subtext="Driving time estimate"
                  icon={Clock}
                  badgeLabel="OSRM"
                  badgeTone="teal"
                />
                <MetricCard
                  label="Est. Fuel Cost"
                  value={formatCurrency(estimatedFuel)}
                  subtext={`${journeyForm.mileage} km/unit @ ₹${journeyForm.fuelPrice}`}
                  icon={Fuel}
                  badgeLabel="CALCULATED"
                  badgeTone="amber"
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
                      Route Summary
                    </div>
                    <div className="mt-1 truncate text-sm font-medium text-slate-100">
                      {routeState.data.originLabel} → {routeState.data.destinationLabel}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleFindStops}
                    disabled={stopsState.loading}
                    className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3.5 py-2 text-xs font-semibold text-teal-200 transition hover:bg-teal-500/25 disabled:opacity-50"
                  >
                    {stopsState.loading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <MapPin className="h-3.5 w-3.5" />
                    )}
                    Find Stops Along Route
                  </button>
                </div>
              </div>
            </>
          ) : (
            <EmptyState
              title="No active route calculated"
              description="Search and select your origin and destination on the left, then click Calculate Driving Route to fetch real OSRM geometry and distance."
            />
          )}

          <RouteMapPreview
            routeCoordinates={routeState.data?.route_coordinates || []}
            origin={
              routeState.data?.origin
                ? { ...routeState.data.origin, display_name: routeState.data.originLabel }
                : journeyForm.origin
            }
            destination={
              routeState.data?.destination
                ? { ...routeState.data.destination, display_name: routeState.data.destinationLabel }
                : journeyForm.destination
            }
            stops={routeStops}
            distanceKm={routeState.data?.distance_km ?? null}
            durationMinutes={routeState.data?.duration_minutes ?? null}
            heightClass="h-96"
          />
        </div>
      </div>
    </div>
  );
}
