"""
backend/services/geo_service.py
===============================
Real-world geocoding, routing, and roadside stop recommendation service using:
- Nominatim (OpenStreetMap geocoding)
- OSRM (Open Source Routing Machine)
- Overpass API (OpenStreetMap corridor POI queries)
- Haversine distance & geometric detour calculations

Rules enforced:
- Never fabricate coordinates, routes, ratings, or prices.
- Return clear UpstreamServiceError when upstream APIs fail or time out.
- Respect public API usage policies via User-Agent headers, corridor queries, and TTL caching.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import threading
import time
from typing import Any, Dict, Iterable, List, Optional, Tuple

import httpx

USER_AGENT = "DriverSafetyPlatform/1.0 (https://github.com/mayankmangla04/ML_mini_project)"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving"
OVERPASS_URLS = [
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

EARTH_RADIUS_KM = 6371.0

CATEGORY_DEFINITIONS: Dict[str, Dict[str, Any]] = {
    "hotels": {
        "label": "Hotels",
        "tag_pairs": [
            ("node", "tourism", "hotel"),
            ("node", "tourism", "motel"),
            ("node", "tourism", "guest_house"),
            ("node", "tourism", "hostel"),
        ],
    },
    "petrol_pumps": {
        "label": "Petrol Pumps",
        "tag_pairs": [
            ("node", "amenity", "fuel"),
        ],
    },
    "restaurants": {
        "label": "Restaurants",
        "tag_pairs": [
            ("node", "amenity", "restaurant"),
            ("node", "amenity", "fast_food"),
            ("node", "amenity", "cafe"),
            ("node", "amenity", "food_court"),
        ],
    },
    "convenience_stores": {
        "label": "Convenience Stores",
        "tag_pairs": [
            ("node", "shop", "convenience"),
            ("node", "shop", "supermarket"),
        ],
    },
    "rest_areas": {
        "label": "Rest Areas",
        "tag_pairs": [
            ("nw", "highway", "rest_area"),
            ("nw", "highway", "services"),
            ("node", "amenity", "resting_area"),
        ],
    },
    "parking_areas": {
        "label": "Parking Areas",
        "tag_pairs": [
            ("nw", "amenity", "parking"),
        ],
    },
}

CATEGORY_ALIASES = {
    "hotel": "hotels",
    "hotels": "hotels",
    "fuel": "petrol_pumps",
    "petrol": "petrol_pumps",
    "petrol_pump": "petrol_pumps",
    "petrol_pumps": "petrol_pumps",
    "gas": "petrol_pumps",
    "restaurant": "restaurants",
    "restaurants": "restaurants",
    "food": "restaurants",
    "convenience": "convenience_stores",
    "convenience_store": "convenience_stores",
    "convenience_stores": "convenience_stores",
    "rest_area": "rest_areas",
    "rest_areas": "rest_areas",
    "services": "rest_areas",
    "parking": "parking_areas",
    "parking_area": "parking_areas",
    "parking_areas": "parking_areas",
}

SAFE_STOP_CATEGORY_PENALTY_KM = {
    "rest_areas": 0.0,
    "petrol_pumps": 0.35,
    "parking_areas": 0.35,
    "hotels": 0.6,
    "restaurants": 0.75,
    "convenience_stores": 1.1,
}


class UpstreamServiceError(Exception):
    """Raised when an external geo API fails, times out, or returns an invalid response."""

    def __init__(self, service: str, message: str, status_code: int = 502):
        super().__init__(message)
        self.service = service
        self.message = message
        self.status_code = status_code


class GeoValidationError(ValueError):
    """Raised when caller input coordinates or parameters are invalid."""


class TTLCache:
    """Thread-safe bounded in-memory TTL cache to reduce repeated public API calls."""

    def __init__(self, ttl_seconds: float = 600.0, max_entries: int = 128):
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries
        self._lock = threading.Lock()
        self._store: Dict[str, Tuple[float, Any]] = {}

    def get(self, key: str) -> Optional[Any]:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None
            expires_at, value = entry
            if now > expires_at:
                del self._store[key]
                return None
            return value

    def set(self, key: str, value: Any) -> None:
        now = time.monotonic()
        with self._lock:
            if len(self._store) >= self.max_entries:
                oldest_key = min(self._store, key=lambda k: self._store[k][0])
                del self._store[oldest_key]
            self._store[key] = (now + self.ttl_seconds, value)


def validate_coordinates(lat: float, lon: float, label: str = "location") -> Tuple[float, float]:
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError) as exc:
        raise GeoValidationError(f"Invalid {label} coordinates.") from exc

    if not math.isfinite(lat_f) or not math.isfinite(lon_f):
        raise GeoValidationError(f"{label} coordinates must be finite numbers.")
    if lat_f < -90.0 or lat_f > 90.0:
        raise GeoValidationError(f"{label} latitude must be between -90 and 90.")
    if lon_f < -180.0 or lon_f > 180.0:
        raise GeoValidationError(f"{label} longitude must be between -180 and 180.")
    return lat_f, lon_f


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Computes great-circle distance in kilometres between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)

    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * (math.sin(dlambda / 2.0) ** 2)
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_KM * c


def normalize_categories(categories: Optional[Iterable[str]]) -> List[str]:
    if not categories:
        return list(CATEGORY_DEFINITIONS.keys())
    normalized: List[str] = []
    for raw in categories:
        key = CATEGORY_ALIASES.get(str(raw).strip().lower())
        if key and key not in normalized:
            normalized.append(key)
    if not normalized:
        raise GeoValidationError(
            f"No valid stop categories specified. Supported: {list(CATEGORY_DEFINITIONS.keys())}"
        )
    return normalized


def downsample_route(
    route_coords: List[Tuple[float, float]],
    max_points: int = 18,
    min_spacing_km: float = 12.0,
) -> List[Tuple[float, float]]:
    """
    Selects representative coordinates along a route polyline for Overpass corridor queries
    while preserving start, end, and corridor coverage.
    """
    if len(route_coords) <= 2:
        return list(route_coords)

    sampled = [route_coords[0]]
    last_kept = route_coords[0]
    for pt in route_coords[1:-1]:
        if haversine_km(last_kept[0], last_kept[1], pt[0], pt[1]) >= min_spacing_km:
            sampled.append(pt)
            last_kept = pt

    if sampled[-1] != route_coords[-1]:
        sampled.append(route_coords[-1])

    if len(sampled) <= max_points:
        return sampled

    step = (len(sampled) - 1) / float(max_points - 1)
    indices = sorted({round(i * step) for i in range(max_points)})
    return [sampled[idx] for idx in indices]


def compute_route_proximity_and_detour(
    place_lat: float,
    place_lon: float,
    route_coords: List[Tuple[float, float]],
) -> Tuple[float, float]:
    """
    Finds the closest route waypoint to the POI and estimates the additional detour distance:
    compares (dist(prev_wp, place) + dist(place, next_wp)) against the highway path
    (dist(prev_wp, w) + dist(w, next_wp)), falling back to 2 * min_dist when road curvature
    makes the chord shorter than the highway path.
    """
    if len(route_coords) == 1:
        dist = haversine_km(place_lat, place_lon, route_coords[0][0], route_coords[0][1])
        return round(dist, 2), round(dist * 2.0, 2)

    min_idx = 0
    min_dist = float("inf")
    for idx, (rlat, rlon) in enumerate(route_coords):
        d = haversine_km(place_lat, place_lon, rlat, rlon)
        if d < min_dist:
            min_dist = d
            min_idx = idx

    w = route_coords[min_idx]
    if 0 < min_idx < len(route_coords) - 1:
        a = route_coords[min_idx - 1]
        b = route_coords[min_idx + 1]
        highway_len = haversine_km(a[0], a[1], w[0], w[1]) + haversine_km(w[0], w[1], b[0], b[1])
        via_place = haversine_km(a[0], a[1], place_lat, place_lon) + haversine_km(
            place_lat, place_lon, b[0], b[1]
        )
        raw_detour = via_place - highway_len
        detour = raw_detour if raw_detour > 0.05 else min_dist * 2.0
    elif min_idx == 0:
        b = route_coords[1]
        highway_len = haversine_km(w[0], w[1], b[0], b[1])
        via_place = min_dist + haversine_km(place_lat, place_lon, b[0], b[1])
        raw_detour = via_place - highway_len
        detour = raw_detour if raw_detour > 0.05 else min_dist * 2.0
    else:
        a = route_coords[-2]
        highway_len = haversine_km(a[0], a[1], w[0], w[1])
        via_place = haversine_km(a[0], a[1], place_lat, place_lon) + min_dist
        raw_detour = via_place - highway_len
        detour = raw_detour if raw_detour > 0.05 else min_dist * 2.0

    detour = min(max(0.0, detour), min_dist * 2.0)
    return round(min_dist, 2), round(detour, 2)


def _extract_real_rating(tags: Dict[str, Any]) -> Optional[float]:
    """Extracts a numeric rating/stars value ONLY if present in OSM tags."""
    for key in ("stars", "rating"):
        raw = tags.get(key)
        if raw is None:
            continue
        match = re.search(r"(\d+(?:\.\d+)?)", str(raw))
        if match:
            val = float(match.group(1))
            if 0.0 < val <= 5.0:
                return round(val, 1)
    return None


def _extract_real_price(tags: Dict[str, Any]) -> Tuple[Optional[float], Optional[str]]:
    """
    Extracts an explicit numeric price/charge ONLY if present in OSM tags.
    Never invents prices.
    """
    price_keys = ("price", "charge", "fee:amount", "fuel:petrol", "fuel:diesel", "fuel:cng")
    for key in price_keys:
        raw = tags.get(key)
        if raw is None:
            continue
        raw_str = str(raw).strip()
        match = re.search(r"(\d+(?:\.\d+)?)", raw_str)
        if match:
            return float(match.group(1)), raw_str
    return None, None


def _classify_osm_element(tags: Dict[str, Any]) -> Optional[str]:
    tourism = tags.get("tourism", "")
    amenity = tags.get("amenity", "")
    shop = tags.get("shop", "")
    highway = tags.get("highway", "")

    if tourism in {"hotel", "motel", "guest_house", "hostel"}:
        return "hotels"
    if amenity == "fuel":
        return "petrol_pumps"
    if amenity in {"restaurant", "fast_food", "cafe", "food_court"}:
        return "restaurants"
    if shop in {"convenience", "supermarket"}:
        return "convenience_stores"
    if highway in {"rest_area", "services"} or amenity == "resting_area":
        return "rest_areas"
    if amenity == "parking" and str(tags.get("access", "")).strip().lower() != "private":
        return "parking_areas"
    return None


def sort_places(
    places: List[Dict[str, Any]],
    sort_by: str = "nearest",
    has_current_position: bool = False,
) -> List[Dict[str, Any]]:
    mode = (sort_by or "nearest").strip().lower()

    if mode == "shortest_detour":
        return sorted(
            places,
            key=lambda p: (
                p["estimated_detour_km"] if p["estimated_detour_km"] is not None else float("inf"),
                p["distance_from_route_km"],
            ),
        )

    if mode == "cheapest":
        return sorted(
            places,
            key=lambda p: (
                0 if p["price"] is not None else 1,
                p["price"] if p["price"] is not None else float("inf"),
                p["distance_from_route_km"],
            ),
        )

    if mode == "highest_rated":
        return sorted(
            places,
            key=lambda p: (
                0 if p["rating"] is not None else 1,
                -(p["rating"] if p["rating"] is not None else 0.0),
                p["distance_from_route_km"],
            ),
        )

    if mode == "safe_priority":
        def _safe_score(place: Dict[str, Any]) -> Tuple[float, float]:
            base_dist = (
                place["distance_from_current_km"]
                if has_current_position and place.get("distance_from_current_km") is not None
                else place["distance_from_route_km"]
            )
            penalty = SAFE_STOP_CATEGORY_PENALTY_KM.get(place.get("category"), 1.0)
            return (base_dist + penalty, base_dist)

        return sorted(places, key=_safe_score)

    # Default: nearest (to current position if provided, else to route)
    if has_current_position:
        return sorted(
            places,
            key=lambda p: (
                p["distance_from_current_km"]
                if p["distance_from_current_km"] is not None
                else float("inf"),
                p["distance_from_route_km"],
            ),
        )
    return sorted(places, key=lambda p: p["distance_from_route_km"])


class GeoService:
    """
    Async-friendly geo service wrapping Nominatim, OSRM, and Overpass with caching.
    """

    def __init__(self, timeout_seconds: float = 15.0, cache_ttl_seconds: float = 600.0):
        self.timeout_seconds = timeout_seconds
        self.cache = TTLCache(ttl_seconds=cache_ttl_seconds, max_entries=128)
        self.headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        }

    def _make_cache_key(self, prefix: str, payload: Any) -> str:
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]
        return f"{prefix}:{digest}"

    async def search_location(self, query: str, limit: int = 5) -> Dict[str, Any]:
        clean_q = (query or "").strip()
        if len(clean_q) < 2:
            raise GeoValidationError("Search query 'q' must be at least 2 characters.")
        limit = max(1, min(int(limit), 10))

        cache_key = self._make_cache_key("nominatim", {"q": clean_q.lower(), "limit": limit})
        cached = self.cache.get(cache_key)
        if cached is not None:
            return {**cached, "cached": True}

        params = {
            "q": clean_q,
            "format": "jsonv2",
            "addressdetails": 1,
            "limit": limit,
        }

        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds, headers=self.headers) as client:
                resp = await client.get(NOMINATIM_URL, params=params)
        except httpx.TimeoutException as exc:
            raise UpstreamServiceError("nominatim", "Nominatim geocoding request timed out.", 504) from exc
        except httpx.RequestError as exc:
            raise UpstreamServiceError("nominatim", f"Nominatim request failed: {exc}", 502) from exc

        if resp.status_code == 429:
            raise UpstreamServiceError("nominatim", "Nominatim rate limit reached. Please retry shortly.", 503)
        if resp.status_code >= 400:
            raise UpstreamServiceError("nominatim", f"Nominatim returned HTTP {resp.status_code}.", 502)

        try:
            items = resp.json()
        except ValueError as exc:
            raise UpstreamServiceError("nominatim", "Nominatim returned invalid JSON.", 502) from exc

        results = []
        for item in items:
            try:
                lat = float(item["lat"])
                lon = float(item["lon"])
            except (KeyError, TypeError, ValueError):
                continue
            results.append(
                {
                    "name": item.get("name") or item.get("display_name", "").split(",")[0].strip(),
                    "display_name": item.get("display_name", ""),
                    "lat": lat,
                    "lon": lon,
                    "type": item.get("type") or item.get("class") or "place",
                    "address": item.get("address", {}),
                }
            )

        payload = {
            "query": clean_q,
            "count": len(results),
            "results": results,
            "source": "nominatim",
            "cached": False,
        }
        self.cache.set(cache_key, payload)
        return payload

    async def get_route(
        self,
        origin_lat: float,
        origin_lon: float,
        dest_lat: float,
        dest_lon: float,
    ) -> Dict[str, Any]:
        o_lat, o_lon = validate_coordinates(origin_lat, origin_lon, "origin")
        d_lat, d_lon = validate_coordinates(dest_lat, dest_lon, "destination")

        cache_key = self._make_cache_key(
            "osrm",
            {
                "o": [round(o_lat, 5), round(o_lon, 5)],
                "d": [round(d_lat, 5), round(d_lon, 5)],
            },
        )
        cached = self.cache.get(cache_key)
        if cached is not None:
            return {**cached, "cached": True}

        url = f"{OSRM_BASE_URL}/{o_lon},{o_lat};{d_lon},{d_lat}"
        params = {
            "overview": "full",
            "geometries": "geojson",
            "steps": "false",
        }

        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds, headers=self.headers) as client:
                resp = await client.get(url, params=params)
        except httpx.TimeoutException as exc:
            raise UpstreamServiceError("osrm", "OSRM routing request timed out.", 504) from exc
        except httpx.RequestError as exc:
            raise UpstreamServiceError("osrm", f"OSRM routing request failed: {exc}", 502) from exc

        if resp.status_code >= 400:
            raise UpstreamServiceError("osrm", f"OSRM returned HTTP {resp.status_code}.", 502)

        try:
            data = resp.json()
        except ValueError as exc:
            raise UpstreamServiceError("osrm", "OSRM returned invalid JSON.", 502) from exc

        if data.get("code") != "Ok" or not data.get("routes"):
            msg = data.get("message") or f"OSRM could not compute a driving route (code={data.get('code')})."
            raise UpstreamServiceError("osrm", msg, 404 if data.get("code") == "NoRoute" else 502)

        route = data["routes"][0]
        geometry = route.get("geometry") or {}
        raw_coords = geometry.get("coordinates") or []
        if not raw_coords:
            raise UpstreamServiceError("osrm", "OSRM returned an empty route geometry.", 502)

        # Convert GeoJSON [lon, lat] -> [lat, lon]
        route_coordinates = [[round(float(c[1]), 6), round(float(c[0]), 6)] for c in raw_coords]
        distance_km = round(float(route.get("distance", 0.0)) / 1000.0, 2)
        duration_seconds = round(float(route.get("duration", 0.0)), 1)
        duration_minutes = round(duration_seconds / 60.0, 1)

        payload = {
            "origin": {"lat": o_lat, "lon": o_lon},
            "destination": {"lat": d_lat, "lon": d_lon},
            "distance_km": distance_km,
            "duration_seconds": duration_seconds,
            "duration_minutes": duration_minutes,
            "geometry": geometry,
            "route_coordinates": route_coordinates,
            "waypoint_count": len(route_coordinates),
            "source": "osrm",
            "cached": False,
        }
        self.cache.set(cache_key, payload)
        return payload

    async def find_stops_along_route(
        self,
        route_coordinates: Optional[List[List[float]]] = None,
        search_radius_km: float = 3.0,
        categories: Optional[List[str]] = None,
        current_lat: Optional[float] = None,
        current_lon: Optional[float] = None,
        sort_by: str = "nearest",
        limit: int = 40,
    ) -> Dict[str, Any]:
        has_current = current_lat is not None and current_lon is not None
        curr_coords: Optional[Tuple[float, float]] = None
        if current_lat is not None or current_lon is not None:
            if not has_current:
                raise GeoValidationError("Both current_lat and current_lon must be provided together.")
            curr_coords = validate_coordinates(current_lat, current_lon, "current_position")

        if route_coordinates is not None:
            if len(route_coordinates) < 2:
                raise GeoValidationError(
                    "At least 2 route coordinates are required to search corridor stops."
                )
            validated_route: List[Tuple[float, float]] = []
            for idx, pt in enumerate(route_coordinates):
                if not isinstance(pt, (list, tuple)) or len(pt) < 2:
                    raise GeoValidationError(f"Route coordinate at index {idx} must be [lat, lon].")
                validated_route.append(validate_coordinates(pt[0], pt[1], f"route[{idx}]"))
            search_mode = "corridor"
            sampled_points = downsample_route(validated_route, max_points=6, min_spacing_km=25.0)
            corridor_points = downsample_route(validated_route, max_points=45, min_spacing_km=3.0)
        else:
            if curr_coords is None:
                raise GeoValidationError(
                    "Provide either route_coordinates (at least 2 points) or current_position."
                )
            search_mode = "gps_nearby"
            sampled_points = [curr_coords]
            corridor_points = [curr_coords]

        try:
            radius_km = float(search_radius_km)
        except (TypeError, ValueError) as exc:
            raise GeoValidationError("Invalid search_radius_km value.") from exc
        if not math.isfinite(radius_km) or radius_km <= 0.0 or radius_km > 25.0:
            raise GeoValidationError("search_radius_km must be > 0 and <= 25 km.")

        selected_categories = normalize_categories(categories)
        radius_m = int(round(radius_km * 1000.0))

        cache_key = self._make_cache_key(
            "overpass",
            {
                "pts": [[round(p[0], 3), round(p[1], 3)] for p in sampled_points],
                "radius_m": radius_m,
                "cats": sorted(selected_categories),
            },
        )
        raw_places = self.cache.get(cache_key)
        was_cached = raw_places is not None

        if raw_places is None:
            disk_lines = [
                f"  node(around:{radius_m},{lat:.5f},{lon:.5f});"
                for lat, lon in sampled_points
            ]
            node_filters: List[str] = []
            extra_filters: List[str] = []
            for cat in selected_categories:
                for elem_kind, tag_key, tag_val in CATEGORY_DEFINITIONS[cat]["tag_pairs"]:
                    if elem_kind == "node":
                        node_filters.append(f'  node.corr["{tag_key}"="{tag_val}"];')
                    else:
                        node_filters.append(f'  node.corr["{tag_key}"="{tag_val}"];')
                        around_coords = ",".join(
                            f"{lat:.5f},{lon:.5f}" for lat, lon in sampled_points
                        )
                        extra_filters.append(
                            f'  way["{tag_key}"="{tag_val}"](around:{radius_m},{around_coords});'
                        )

            overpass_query = (
                "[out:json][timeout:18];\n(\n"
                + "\n".join(disk_lines)
                + "\n)->.corr;\n(\n"
                + "\n".join(node_filters + extra_filters)
                + "\n);\nout center 200;"
            )

            elements = await self._query_overpass(overpass_query)
            raw_places = self._parse_overpass_elements(
                elements,
                selected_categories=selected_categories,
                corridor_points=corridor_points,
                max_route_dist_km=radius_km,
            )
            self.cache.set(cache_key, raw_places)

        # Enrich with current_position distance if supplied (not baked into Overpass cache)
        enriched: List[Dict[str, Any]] = []
        for place in raw_places:
            item = dict(place)
            if curr_coords is not None:
                item["distance_from_current_km"] = round(
                    haversine_km(curr_coords[0], curr_coords[1], item["lat"], item["lon"]),
                    2,
                )
            else:
                item["distance_from_current_km"] = None
            enriched.append(item)

        sorted_places = sort_places(enriched, sort_by=sort_by, has_current_position=has_current)
        capped = sorted_places[: max(1, min(int(limit), 100))]

        comparable_rating_count = sum(1 for p in capped if p["rating"] is not None)
        comparable_price_count = sum(1 for p in capped if p["price"] is not None)

        return {
            "count": len(capped),
            "total_found": len(sorted_places),
            "search_mode": search_mode,
            "search_radius_km": radius_km,
            "categories": selected_categories,
            "sort_by": sort_by,
            "corridor_sample_points": len(sampled_points),
            "comparable_rating_count": comparable_rating_count,
            "comparable_price_count": comparable_price_count,
            "places": capped,
            "source": "overpass",
            "data_disclaimer": "Locations are sourced from OpenStreetMap (Overpass API) and are not officially verified for real-time parking availability or safety.",
            "cached": was_cached,
        }

    async def _query_overpass(self, query: str) -> List[Dict[str, Any]]:
        last_error: Optional[UpstreamServiceError] = None
        overpass_headers = {
            "User-Agent": USER_AGENT,
            "Accept": "*/*",
        }
        async with httpx.AsyncClient(
            timeout=20.0,
            headers=overpass_headers,
        ) as client:
            for endpoint in OVERPASS_URLS:
                try:
                    resp = await client.post(endpoint, data={"data": query})
                except httpx.TimeoutException:
                    last_error = UpstreamServiceError("overpass", "Overpass API request timed out.", 504)
                    continue
                except httpx.RequestError as exc:
                    last_error = UpstreamServiceError("overpass", f"Overpass request failed: {exc}", 502)
                    continue

                if resp.status_code in (429, 504, 502, 503):
                    last_error = UpstreamServiceError(
                        "overpass",
                        f"Overpass server unavailable (HTTP {resp.status_code}).",
                        503 if resp.status_code == 429 else 502,
                    )
                    continue

                if resp.status_code >= 400:
                    last_error = UpstreamServiceError("overpass", f"Overpass returned HTTP {resp.status_code}.", 502)
                    continue

                try:
                    data = resp.json()
                except ValueError:
                    last_error = UpstreamServiceError("overpass", "Overpass returned non-JSON response.", 502)
                    continue

                if "elements" not in data:
                    last_error = UpstreamServiceError("overpass", "Overpass response missing elements.", 502)
                    continue

                if data.get("remark") and not data.get("elements"):
                    last_error = UpstreamServiceError(
                        "overpass",
                        f"Overpass runtime error: {data['remark']}",
                        502,
                    )
                    continue

                return data.get("elements", [])

        raise last_error or UpstreamServiceError("overpass", "All Overpass endpoints failed.", 502)

    def _parse_overpass_elements(
        self,
        elements: List[Dict[str, Any]],
        selected_categories: List[str],
        corridor_points: List[Tuple[float, float]],
        max_route_dist_km: float,
    ) -> List[Dict[str, Any]]:
        seen_ids = set()
        places: List[Dict[str, Any]] = []

        for elem in elements:
            osm_type = elem.get("type", "node")
            osm_id = elem.get("id")
            unique_id = f"{osm_type}_{osm_id}"
            if unique_id in seen_ids:
                continue

            tags = elem.get("tags") or {}
            category = _classify_osm_element(tags)
            if category is None or category not in selected_categories:
                continue

            lat = elem.get("lat")
            lon = elem.get("lon")
            if (lat is None or lon is None) and isinstance(elem.get("center"), dict):
                lat = elem["center"].get("lat")
                lon = elem["center"].get("lon")
            if lat is None or lon is None:
                continue

            lat_f = float(lat)
            lon_f = float(lon)

            dist_from_route_km, detour_km = compute_route_proximity_and_detour(
                lat_f, lon_f, corridor_points
            )
            if dist_from_route_km > max_route_dist_km * 1.35:
                continue

            seen_ids.add(unique_id)
            cat_label = CATEGORY_DEFINITIONS[category]["label"].rstrip("s")
            name = (tags.get("name") or tags.get("brand") or f"Unnamed {cat_label}").strip()
            rating = _extract_real_rating(tags)
            price, price_label = _extract_real_price(tags)

            places.append(
                {
                    "id": unique_id,
                    "name": name,
                    "category": category,
                    "category_label": CATEGORY_DEFINITIONS[category]["label"],
                    "lat": round(lat_f, 6),
                    "lon": round(lon_f, 6),
                    "distance_from_route_km": dist_from_route_km,
                    "distance_from_current_km": None,
                    "estimated_detour_km": detour_km,
                    "opening_hours": tags.get("opening_hours"),
                    "rating": rating,
                    "price": price,
                    "price_label": price_label,
                    "brand": tags.get("brand"),
                    "phone": tags.get("phone") or tags.get("contact:phone"),
                    "source_label": "OpenStreetMap-listed",
                    "verified": False,
                    "navigation_url": f"https://www.google.com/maps/dir/?api=1&destination={lat_f:.6f},{lon_f:.6f}",
                    "osm_url": f"https://www.openstreetmap.org/?mlat={lat_f:.6f}&mlon={lon_f:.6f}#map=16/{lat_f:.6f}/{lon_f:.6f}",
                }
            )

        return places
