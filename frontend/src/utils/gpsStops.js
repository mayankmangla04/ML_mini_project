const EARTH_RADIUS_KM = 6371.0;

export const DEFAULT_GPS_STOP_THROTTLE = {
  minMoveKm: 0.4,
  minIntervalMs: 45000,
  escalationMinIntervalMs: 10000,
  stalePositionMs: 120000,
  poorAccuracyMeters: 1000,
  searchRadiusKm: 5,
};

export const GPS_SAFE_STOP_CATEGORIES = [
  "rest_areas",
  "parking_areas",
  "petrol_pumps",
  "hotels",
  "restaurants",
];

const CATEGORY_PRIORITY_PENALTY_KM = {
  rest_areas: 0.0,
  petrol_pumps: 0.35,
  parking_areas: 0.35,
  hotels: 0.6,
  restaurants: 0.75,
  convenience_stores: 1.1,
};

export function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return Infinity;
  }
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dPhi = ((lat2 - lat1) * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export function evaluateGpsQuality(position, nowMs = Date.now()) {
  if (!position || !Number.isFinite(position.lat) || !Number.isFinite(position.lon)) {
    return {
      valid: false,
      isStale: true,
      ageSeconds: null,
      isPoorAccuracy: true,
      accuracyMeters: null,
    };
  }
  const ts = Number.isFinite(position.timestampMs) ? position.timestampMs : nowMs;
  const ageMs = Math.max(0, nowMs - ts);
  const accuracyMeters = Number.isFinite(position.accuracyMeters)
    ? Math.round(position.accuracyMeters)
    : null;

  return {
    valid: true,
    isStale: ageMs > DEFAULT_GPS_STOP_THROTTLE.stalePositionMs,
    ageSeconds: Math.round(ageMs / 1000),
    isPoorAccuracy:
      accuracyMeters !== null && accuracyMeters > DEFAULT_GPS_STOP_THROTTLE.poorAccuracyMeters,
    accuracyMeters,
  };
}

function warningSeverityRank(level) {
  if (level === "WARNING" || level === "CRITICAL") return 2;
  if (level === "ADVISORY") return 1;
  return 0;
}

/**
 * Throttles nearby stop Overpass queries so live GPS / 7 FPS telemetry never spams upstream APIs.
 */
export function shouldFetchNearbyStops({
  nextPosition,
  lastFetchPosition = null,
  lastFetchAtMs = 0,
  nowMs = Date.now(),
  warningLevel = "NORMAL",
  lastWarningLevel = "NORMAL",
  hasLoadedOnce = false,
  loading = false,
  minMoveKm = DEFAULT_GPS_STOP_THROTTLE.minMoveKm,
  minIntervalMs = DEFAULT_GPS_STOP_THROTTLE.minIntervalMs,
  escalationMinIntervalMs = DEFAULT_GPS_STOP_THROTTLE.escalationMinIntervalMs,
} = {}) {
  if (loading) {
    return { shouldFetch: false, reason: "in_flight" };
  }
  if (!nextPosition || !Number.isFinite(nextPosition.lat) || !Number.isFinite(nextPosition.lon)) {
    return { shouldFetch: false, reason: "missing_position" };
  }
  if (!hasLoadedOnce || !lastFetchPosition || !lastFetchAtMs) {
    return { shouldFetch: true, reason: "initial_gps_lock" };
  }

  const elapsedMs = Math.max(0, nowMs - lastFetchAtMs);
  const movedKm = haversineDistanceKm(
    lastFetchPosition.lat,
    lastFetchPosition.lon,
    nextPosition.lat,
    nextPosition.lon
  );

  const escalated = warningSeverityRank(warningLevel) > warningSeverityRank(lastWarningLevel);
  if (escalated && elapsedMs >= escalationMinIntervalMs) {
    return { shouldFetch: true, reason: "warning_escalation" };
  }

  if (movedKm >= minMoveKm && elapsedMs >= escalationMinIntervalMs) {
    return { shouldFetch: true, reason: "moved_threshold" };
  }

  if (elapsedMs >= minIntervalMs) {
    return { shouldFetch: true, reason: "interval_refresh" };
  }

  return { shouldFetch: false, reason: "throttled" };
}

export function prioritizeNearbyStops(places = [], warningLevel = "NORMAL") {
  if (!Array.isArray(places) || places.length === 0) return [];
  const list = [...places];

  if (warningLevel === "WARNING" || warningLevel === "CRITICAL" || warningLevel === "ADVISORY") {
    return list.sort((a, b) => {
      const distA = a.distance_from_current_km ?? a.distance_from_route_km ?? Infinity;
      const distB = b.distance_from_current_km ?? b.distance_from_route_km ?? Infinity;
      const scoreA = distA + (CATEGORY_PRIORITY_PENALTY_KM[a.category] ?? 1.0);
      const scoreB = distB + (CATEGORY_PRIORITY_PENALTY_KM[b.category] ?? 1.0);
      if (scoreA !== scoreB) return scoreA - scoreB;
      return distA - distB;
    });
  }

  return list.sort((a, b) => {
    const distA = a.distance_from_current_km ?? a.distance_from_route_km ?? Infinity;
    const distB = b.distance_from_current_km ?? b.distance_from_route_km ?? Infinity;
    return distA - distB;
  });
}

export function mapGeolocationError(err) {
  if (!err) {
    return {
      code: "UNKNOWN",
      message: "Location lookup failed. Manual Journey Planner remains available.",
    };
  }
  if (err.code === 1) {
    return {
      code: "PERMISSION_DENIED",
      message:
        "Location permission was denied. Manual Journey Planner and Smart Rest Stops remain available.",
    };
  }
  if (err.code === 2) {
    return {
      code: "POSITION_UNAVAILABLE",
      message: "Current GPS position is unavailable from your device/network.",
    };
  }
  if (err.code === 3) {
    return {
      code: "TIMEOUT",
      message: "GPS location request timed out. You can retry when signal improves.",
    };
  }
  return {
    code: "ERROR",
    message: err.message || "Unable to read browser location.",
  };
}
