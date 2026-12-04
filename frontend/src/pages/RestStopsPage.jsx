import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Clock,
  ExternalLink,
  Filter,
  LayoutGrid,
  List,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
  RefreshCw,
  Search,
  Star,
  Tag,
} from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import NearbySafeStopsPanel from "../components/NearbySafeStopsPanel";
import RouteMapPreview from "../components/RouteMapPreview";
import StatusBadge from "../components/StatusBadge";
import EmptyState from "../components/EmptyState";
import {
  SORT_OPTIONS,
  STOP_CATEGORY_OPTIONS,
  buildRouteSignature,
  formatDistanceKm,
} from "../utils/formatters";

const RADIUS_CHOICES = [1, 3, 5, 10, 15];

function sortPlacesClientSide(places, sortBy, hasCurrentPos) {
  const list = [...places];
  if (sortBy === "shortest_detour") {
    return list.sort(
      (a, b) =>
        (a.estimated_detour_km ?? Infinity) - (b.estimated_detour_km ?? Infinity) ||
        a.distance_from_route_km - b.distance_from_route_km
    );
  }
  if (sortBy === "cheapest") {
    return list.sort((a, b) => {
      const aHas = a.price != null ? 0 : 1;
      const bHas = b.price != null ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (a.price != null && b.price != null && a.price !== b.price) {
        return a.price - b.price;
      }
      return a.distance_from_route_km - b.distance_from_route_km;
    });
  }
  if (sortBy === "highest_rated") {
    return list.sort((a, b) => {
      const aHas = a.rating != null ? 0 : 1;
      const bHas = b.rating != null ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (a.rating != null && b.rating != null && a.rating !== b.rating) {
        return b.rating - a.rating;
      }
      return a.distance_from_route_km - b.distance_from_route_km;
    });
  }
  if (hasCurrentPos) {
    return list.sort(
      (a, b) =>
        (a.distance_from_current_km ?? Infinity) - (b.distance_from_current_km ?? Infinity) ||
        a.distance_from_route_km - b.distance_from_route_km
    );
  }
  return list.sort((a, b) => a.distance_from_route_km - b.distance_from_route_km);
}

export default function RestStopsPage() {
  const {
    routeState,
    journeyForm,
    setJourneyForm,
    stopsState,
    setStopsState,
    loadStopsForRoute,
    monitoringState,
    gpsStopsState,
  } = usePlatform();

  const [selectedCategories, setSelectedCategories] = useState(
    stopsState.categories || journeyForm.preferredCategories
  );
  const [sortBy, setSortBy] = useState(stopsState.sortBy || "nearest");
  const [textFilter, setTextFilter] = useState("");
  const [viewMode, setViewMode] = useState("split"); // "split" | "list" | "map"
  const [focusedStopId, setFocusedStopId] = useState(null);
  const [currentPosition, setCurrentPosition] = useState(null);
  const [geoStatus, setGeoStatus] = useState(null);

  const currentRouteSig = buildRouteSignature(routeState.data);
  const stopsMatchCurrentRoute =
    Boolean(stopsState.data) && stopsState.routeSignature === currentRouteSig;

  const toggleCategory = (catId) => {
    setSelectedCategories((prev) => {
      const next = prev.includes(catId) ? prev.filter((c) => c !== catId) : [...prev, catId];
      setJourneyForm((jf) => ({ ...jf, preferredCategories: next }));
      return next;
    });
  };

  const handleSelectAllCategories = () => {
    const all = STOP_CATEGORY_OPTIONS.map((c) => c.id);
    setSelectedCategories(all);
    setJourneyForm((jf) => ({ ...jf, preferredCategories: all }));
  };

  const handleRadiusChange = (nextRadius) => {
    setJourneyForm((jf) => ({ ...jf, searchRadiusKm: nextRadius }));
  };

  const handleRequestGps = () => {
    if (!navigator.geolocation) {
      setGeoStatus("Browser geolocation is not supported.");
      return;
    }
    setGeoStatus("Requesting GPS permission...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        setCurrentPosition(coords);
        setGeoStatus(`GPS locked (${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)})`);
      },
      (err) => {
        setGeoStatus(`Location unavailable: ${err.message}`);
      },
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  const handleSearchStops = async (nextSort = sortBy) => {
    if (selectedCategories.length === 0) return;
    setFocusedStopId(null);
    await loadStopsForRoute({
      categories: selectedCategories,
      sortBy: nextSort,
      searchRadiusKm: journeyForm.searchRadiusKm,
      currentPosition,
    });
  };

  const handleSortChange = async (nextSort) => {
    setSortBy(nextSort);
    setStopsState((prev) => ({ ...prev, sortBy: nextSort }));
    // If stops are already loaded for current route/radius/categories, sort instantaneously without hammering Overpass
    const sameCats =
      stopsMatchCurrentRoute &&
      JSON.stringify([...(stopsState.categories || [])].sort()) ===
        JSON.stringify([...selectedCategories].sort()) &&
      Number(stopsState.searchRadiusKm) === Number(journeyForm.searchRadiusKm);

    if (!sameCats && stopsMatchCurrentRoute) {
      await handleSearchStops(nextSort);
    }
  };

  const rawPlaces = stopsMatchCurrentRoute ? stopsState.data?.places || [] : [];
  const comparableRatings = stopsMatchCurrentRoute
    ? stopsState.data?.comparable_rating_count || 0
    : 0;
  const comparablePrices = stopsMatchCurrentRoute
    ? stopsState.data?.comparable_price_count || 0
    : 0;

  const filteredAndSortedPlaces = useMemo(() => {
    const q = textFilter.trim().toLowerCase();
    const filtered = q
      ? rawPlaces.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.brand && p.brand.toLowerCase().includes(q)) ||
            p.category_label.toLowerCase().includes(q)
        )
      : rawPlaces;
    return sortPlacesClientSide(filtered, sortBy, Boolean(currentPosition));
  }, [rawPlaces, textFilter, sortBy, currentPosition]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Smart Rest Stops
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Route-corridor roadside places queried from OpenStreetMap Overpass API.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRequestGps}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-200"
          >
            <LocateFixed className="h-3.5 w-3.5 text-teal-400" />
            {currentPosition ? "Refresh GPS" : "Use My GPS"}
          </button>
          <StatusBadge label="OVERPASS LIVE" tone="teal" />
        </div>
      </div>

      {geoStatus && <p className="font-mono text-xs text-slate-400">{geoStatus}</p>}

      {!routeState.data ? (
        <div className="space-y-6">
          <NearbySafeStopsPanel
            warningLevel={
              monitoringState.telemetry?.warning?.severity === "CRITICAL"
                ? "CRITICAL"
                : monitoringState.active
                ? monitoringState.telemetry?.warning?.state || "NORMAL"
                : "IDLE"
            }
          />
          <EmptyState
            title="Plan a full route for corridor-wide rest stops"
            description="To search stops along an entire origin-to-destination highway corridor (instead of just around your GPS location), calculate a route in Journey Planner."
            action={
              <Link
                to="/journey"
                className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-navy-950 hover:bg-teal-400"
              >
                Go to Journey Planner
              </Link>
            }
          />
        </div>
      ) : (
        <>
          {/* Filter, Radius, Search & View Controls */}
          <div className="space-y-4 rounded-xl border border-slate-800 bg-navy-900/90 p-4">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-slate-300">
                    <Filter className="h-3.5 w-3.5 text-teal-400" />
                    Stop Categories
                  </span>
                  <button
                    type="button"
                    onClick={handleSelectAllCategories}
                    className="text-[11px] font-medium text-teal-300 hover:text-teal-200"
                  >
                    Select all
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {STOP_CATEGORY_OPTIONS.map((cat) => {
                    const active = selectedCategories.includes(cat.id);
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

              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                    Corridor Radius
                  </label>
                  <select
                    value={journeyForm.searchRadiusKm}
                    onChange={(e) => handleRadiusChange(Number(e.target.value))}
                    className="mt-1.5 rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                  >
                    {RADIUS_CHOICES.map((r) => (
                      <option key={r} value={r}>
                        {r} km
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
                    Sort By
                  </label>
                  <select
                    value={sortBy}
                    onChange={(e) => handleSortChange(e.target.value)}
                    className="mt-1.5 rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                  >
                    {SORT_OPTIONS.map((opt) => {
                      const noPrices =
                        opt.id === "cheapest" && stopsMatchCurrentRoute && comparablePrices === 0;
                      const noRatings =
                        opt.id === "highest_rated" &&
                        stopsMatchCurrentRoute &&
                        comparableRatings === 0;
                      return (
                        <option key={opt.id} value={opt.id} disabled={noPrices || noRatings}>
                          {opt.label}
                          {noPrices ? " — Unavailable" : noRatings ? " — Unavailable" : ""}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => handleSearchStops(sortBy)}
                  disabled={stopsState.loading || selectedCategories.length === 0}
                  className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-navy-950 transition hover:bg-teal-400 disabled:opacity-50"
                >
                  {stopsState.loading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <MapPin className="h-4 w-4" />
                  )}
                  {stopsMatchCurrentRoute ? "Refresh Stops" : "Fetch Stops"}
                </button>
              </div>
            </div>

            {/* Secondary Bar: Search within results + Map/List View Switcher */}
            <div className="flex flex-col gap-3 border-t border-slate-800 pt-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={textFilter}
                  onChange={(e) => setTextFilter(e.target.value)}
                  placeholder="Filter returned stops by name or brand..."
                  className="w-full rounded-lg border border-slate-700 bg-navy-950 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-teal-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setViewMode("split")}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                    viewMode === "split"
                      ? "border-teal-500/40 bg-teal-500/15 text-teal-200"
                      : "border-slate-700 bg-navy-950 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" /> Split
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                    viewMode === "list"
                      ? "border-teal-500/40 bg-teal-500/15 text-teal-200"
                      : "border-slate-700 bg-navy-950 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <List className="h-3.5 w-3.5" /> List
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("map")}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                    viewMode === "map"
                      ? "border-teal-500/40 bg-teal-500/15 text-teal-200"
                      : "border-slate-700 bg-navy-950 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <MapIcon className="h-3.5 w-3.5" /> Map
                </button>
              </div>
            </div>

            {stopsMatchCurrentRoute && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span>
                  Showing <strong className="text-slate-100">{filteredAndSortedPlaces.length}</strong>{" "}
                  of {stopsState.data.total_found} corridor POIs ({stopsState.data.cached ? "cached" : "live"})
                </span>
                <span>•</span>
                <span>Real ratings: {comparableRatings}</span>
                <span>•</span>
                <span>Real prices: {comparablePrices}</span>
              </div>
            )}
          </div>

          {stopsState.error && (
            <EmptyState
              variant="error"
              title="Overpass Stop Lookup Failed"
              description={stopsState.error}
              action={
                <button
                  type="button"
                  onClick={() => handleSearchStops(sortBy)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry Overpass Query
                </button>
              }
            />
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* List Panel */}
            {viewMode !== "map" && (
              <div className={`space-y-3 ${viewMode === "split" ? "lg:col-span-7" : "lg:col-span-12"}`}>
                {!stopsState.loading && !stopsState.error && filteredAndSortedPlaces.length === 0 && (
                  <EmptyState
                    title={
                      stopsMatchCurrentRoute
                        ? "No stops matched your filters"
                        : "Ready to search corridor stops"
                    }
                    description={
                      stopsMatchCurrentRoute
                        ? "Try clearing your text search, widening the corridor radius, or selecting more categories."
                        : "Click Fetch Stops to query real hotels, petrol pumps, restaurants, convenience stores, and rest areas along this route."
                    }
                  />
                )}

                {filteredAndSortedPlaces.map((place) => (
                  <div
                    key={place.id}
                    className={`rounded-xl border p-4 transition ${
                      focusedStopId === place.id
                        ? "border-teal-500/60 bg-navy-850"
                        : "border-slate-800 bg-navy-900/90 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-100">{place.name}</h3>
                          <StatusBadge label={place.category_label} tone="teal" />
                          {place.brand && place.brand !== place.name && (
                            <StatusBadge label={place.brand} tone="slate" />
                          )}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-slate-300">
                          <span>From route: {formatDistanceKm(place.distance_from_route_km)}</span>
                          <span>Detour: +{formatDistanceKm(place.estimated_detour_km)}</span>
                          {place.distance_from_current_km != null && (
                            <span className="text-teal-300">
                              From GPS: {formatDistanceKm(place.distance_from_current_km)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap gap-2">
                        {viewMode !== "list" && (
                          <button
                            type="button"
                            onClick={() => setFocusedStopId(place.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-navy-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-teal-500/40 hover:text-teal-200"
                          >
                            <MapPin className="h-3.5 w-3.5 text-teal-400" />
                            Map
                          </button>
                        )}
                        <a
                          href={place.navigation_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-medium text-teal-200 hover:bg-teal-500/25"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                          Navigate
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-4 border-t border-slate-800/80 pt-2.5 text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5 text-slate-500" />
                        Hours: {place.opening_hours || "N/A"}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Star className="h-3.5 w-3.5 text-amber-400" />
                        Rating: {place.rating != null ? `${place.rating} / 5` : "N/A (not in OSM)"}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Tag className="h-3.5 w-3.5 text-sky-400" />
                        Price:{" "}
                        {place.price_label || (place.price != null ? place.price : "N/A (not in OSM)")}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Map Panel */}
            {viewMode !== "list" && (
              <div className={viewMode === "split" ? "lg:col-span-5" : "lg:col-span-12"}>
                <div className="sticky top-20 space-y-2">
                  <RouteMapPreview
                    routeCoordinates={routeState.data.route_coordinates}
                    origin={{
                      ...routeState.data.origin,
                      display_name: routeState.data.originLabel,
                    }}
                    destination={{
                      ...routeState.data.destination,
                      display_name: routeState.data.destinationLabel,
                    }}
                    currentPosition={currentPosition || gpsStopsState.position}
                    stops={filteredAndSortedPlaces}
                    distanceKm={routeState.data.distance_km}
                    durationMinutes={routeState.data.duration_minutes}
                    focusedStopId={focusedStopId}
                    heightClass={viewMode === "map" ? "h-[560px]" : "h-[460px]"}
                  />
                  <p className="text-[11px] text-slate-400">
                    Only real OpenStreetMap tags are shown. Ratings and prices remain &ldquo;N/A&rdquo; unless tagged upstream.
                  </p>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
