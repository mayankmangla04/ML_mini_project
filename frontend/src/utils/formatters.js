export function formatDurationMinutes(totalMinutes) {
  if (totalMinutes == null || !Number.isFinite(Number(totalMinutes))) {
    return "N/A";
  }
  const mins = Math.round(Number(totalMinutes));
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours === 0) return `${rem} min`;
  return `${hours}h ${rem}m`;
}

export function formatDistanceKm(km) {
  if (km == null || !Number.isFinite(Number(km))) {
    return "N/A";
  }
  return `${Number(km).toFixed(2)} km`;
}

export function formatCurrency(amount) {
  if (amount == null || !Number.isFinite(Number(amount))) {
    return "N/A";
  }
  return `₹${Number(amount).toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function formatMetricNumber(val, decimals = 2, suffix = "") {
  if (val == null || !Number.isFinite(Number(val))) {
    return "—";
  }
  return `${Number(val).toFixed(decimals)}${suffix}`;
}

/**
 * Computes estimated fuel cost from real route distance, user-entered mileage (km/unit),
 * and user-entered fuel price (currency/unit). Returns null if inputs are incomplete or invalid.
 */
export function calculateEstimatedFuelCost(distanceKm, mileage, fuelPrice) {
  const d = Number(distanceKm);
  const m = Number(mileage);
  const p = Number(fuelPrice);
  if (
    distanceKm === null ||
    distanceKm === undefined ||
    mileage === null ||
    mileage === undefined ||
    fuelPrice === null ||
    fuelPrice === undefined ||
    !Number.isFinite(d) ||
    d <= 0 ||
    !Number.isFinite(m) ||
    m <= 0 ||
    !Number.isFinite(p) ||
    p < 0
  ) {
    return null;
  }
  return (d / m) * p;
}

export function buildRouteSignature(routeData) {
  if (!routeData?.origin || !routeData?.destination) return null;
  return `${Number(routeData.origin.lat).toFixed(5)},${Number(routeData.origin.lon).toFixed(5)}->${Number(routeData.destination.lat).toFixed(5)},${Number(routeData.destination.lon).toFixed(5)}`;
}

export const STOP_CATEGORY_OPTIONS = [
  { id: "rest_areas", label: "Rest Areas" },
  { id: "parking_areas", label: "Parking Areas" },
  { id: "petrol_pumps", label: "Petrol Pumps" },
  { id: "hotels", label: "Hotels" },
  { id: "restaurants", label: "Restaurants" },
  { id: "convenience_stores", label: "Convenience Stores" },
];

export const SORT_OPTIONS = [
  { id: "nearest", label: "Nearest" },
  { id: "safe_priority", label: "Safe Rest Priority" },
  { id: "shortest_detour", label: "Shortest Detour" },
  { id: "cheapest", label: "Cheapest (Real Price Data Only)" },
  { id: "highest_rated", label: "Highest Rated (Real Ratings Only)" },
];
