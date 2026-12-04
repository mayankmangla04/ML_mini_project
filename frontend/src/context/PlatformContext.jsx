import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { calculateRoute, checkHealth, fetchRecommendedStops } from "../services/api";
import { STOP_CATEGORY_OPTIONS, buildRouteSignature } from "../utils/formatters";

const STORAGE_KEY = "driveguard_platform_v1";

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
    sessionId: null,
    audioEnabled: true,
    telemetry: null,
    history: [],
    error: null,
    fps: 0,
  });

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
      // Invalidate route-dependent stops immediately when planning a new route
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
