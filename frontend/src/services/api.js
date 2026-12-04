import { API_BASE_URL } from "../config/apiConfig";

export class ApiError extends Error {
  constructor(message, status = 500, service = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.service = service;
  }
}

async function parseErrorResponse(response) {
  let message = `Request failed with status ${response.status}`;
  let service = null;
  try {
    const body = await response.json();
    if (body?.detail) {
      if (typeof body.detail === "string") {
        message = body.detail;
      } else if (typeof body.detail === "object") {
        message = body.detail.message || JSON.stringify(body.detail);
        service = body.detail.service || null;
      }
    }
  } catch {
    // Keep default status message when body is non-JSON
  }
  return new ApiError(message, response.status, service);
}

async function requestJson(path, options = {}) {
  const url = `${API_BASE_URL}${path}`;
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    throw new ApiError(
      `Unable to reach backend at ${API_BASE_URL}. Verify the FastAPI server is running.`,
      0
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return response.json();
}

export async function checkHealth() {
  return requestJson("/api/health");
}

export async function searchLocations(query, limit = 5) {
  const params = new URLSearchParams({ q: query.trim(), limit: String(limit) });
  return requestJson(`/api/geo/search?${params.toString()}`);
}

export async function calculateRoute(origin, destination) {
  return requestJson("/api/geo/route", {
    method: "POST",
    body: JSON.stringify({
      origin: { lat: origin.lat, lon: origin.lon },
      destination: { lat: destination.lat, lon: destination.lon },
    }),
  });
}

export async function fetchRecommendedStops({
  routeCoordinates = null,
  searchRadiusKm = 3.0,
  categories = null,
  currentPosition = null,
  sortBy = "nearest",
  limit = 40,
}) {
  return requestJson("/api/geo/stops", {
    method: "POST",
    body: JSON.stringify({
      route_coordinates: routeCoordinates,
      search_radius_km: Number(searchRadiusKm),
      categories,
      current_position: currentPosition,
      sort_by: sortBy,
      limit,
    }),
  });
}

export async function createMonitoringSession({ audioEnabled = true } = {}) {
  return requestJson("/api/monitor/session", {
    method: "POST",
    body: JSON.stringify({ audio_enabled: audioEnabled }),
  });
}

export async function resetMonitoringSession(sessionId) {
  return requestJson(`/api/monitor/session/${encodeURIComponent(sessionId)}/reset`, {
    method: "POST",
  });
}

export async function acknowledgeMonitoringAlarm(sessionId) {
  return requestJson(`/api/monitor/session/${encodeURIComponent(sessionId)}/acknowledge`, {
    method: "POST",
  });
}

export async function updateMonitoringAudio(sessionId, audioEnabled) {
  return requestJson(`/api/monitor/session/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify({ audio_enabled: Boolean(audioEnabled) }),
  });
}

export async function deleteMonitoringSession(sessionId) {
  return requestJson(`/api/monitor/session/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}

export async function uploadMonitorFrame(sessionId, frameBlob, mirror = false, signal = undefined) {
  const formData = new FormData();
  formData.append("file", frameBlob, "frame.jpg");
  if (sessionId) {
    formData.append("session_id", sessionId);
  }
  formData.append("mirror", String(Boolean(mirror)));

  return requestJson("/api/monitor/frame", {
    method: "POST",
    body: formData,
    signal,
  });
}
