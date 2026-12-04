"""
backend/test_stage2.py
======================
Stage 2 verification tests:
- Unit tests (Haversine distance, detour calculation, OSM parsing, sorting, invalid coordinates, upstream failures)
- Optional live integration test (--live) against Nominatim, OSRM, and Overpass using:
    Origin: Mathura, India
    Destination: New Delhi, India
"""

from __future__ import annotations

import argparse
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend.app import app
from backend.routes.geo_routes import geo_service
from backend.services.geo_service import (
    GeoService,
    compute_route_proximity_and_detour,
    haversine_km,
    sort_places,
)


def test_haversine_and_detour():
    # Mathura (~27.4924, 77.6737) to New Delhi (~28.6139, 77.2090) ~ 132-140 km straight-line
    d = haversine_km(27.4924, 77.6737, 28.6139, 77.2090)
    assert 125.0 < d < 145.0, f"Unexpected Haversine distance: {d}"

    route = [[27.4924, 77.6737], [28.0, 77.5], [28.6139, 77.2090]]
    dist_route, detour = compute_route_proximity_and_detour(28.02, 77.52, route)
    assert 0.0 <= dist_route < 5.0
    assert detour >= 0.0


def test_osm_parsing_and_honest_metadata():
    svc = GeoService()
    corridor = [[27.4924, 77.6737], [27.55, 77.65]]
    elements = [
        {
            "type": "node",
            "id": 101,
            "lat": 27.51,
            "lon": 77.66,
            "tags": {"amenity": "fuel", "name": "Highway Fuel Station", "opening_hours": "24/7"},
        },
        {
            "type": "node",
            "id": 102,
            "lat": 27.52,
            "lon": 77.66,
            "tags": {"tourism": "hotel", "name": "NH2 Inn", "stars": "3", "price": "1800"},
        },
        {
            "type": "node",
            "id": 103,
            "lat": 27.53,
            "lon": 77.65,
            "tags": {"amenity": "restaurant", "name": "Dhaba Stop"},
        },
    ]
    parsed = svc._parse_overpass_elements(
        elements,
        selected_categories=["petrol_pumps", "hotels", "restaurants"],
        corridor_points=corridor,
        max_route_dist_km=5.0,
    )
    assert len(parsed) == 3
    by_id = {p["id"]: p for p in parsed}

    # Never fabricate rating or price when missing
    assert by_id["node_101"]["rating"] is None
    assert by_id["node_101"]["price"] is None
    assert by_id["node_101"]["opening_hours"] == "24/7"
    assert "google.com/maps/dir/" in by_id["node_101"]["navigation_url"]

    # Extract only when real tags exist
    assert by_id["node_102"]["rating"] == 3.0
    assert by_id["node_102"]["price"] == 1800.0


def test_sorting_modes():
    places = [
        {
            "id": "a",
            "distance_from_route_km": 2.0,
            "distance_from_current_km": 10.0,
            "estimated_detour_km": 4.0,
            "price": None,
            "rating": None,
        },
        {
            "id": "b",
            "distance_from_route_km": 5.0,
            "distance_from_current_km": 1.5,
            "estimated_detour_km": 1.2,
            "price": 250.0,
            "rating": 4.5,
        },
        {
            "id": "c",
            "distance_from_route_km": 3.0,
            "distance_from_current_km": 4.0,
            "estimated_detour_km": 2.5,
            "price": 120.0,
            "rating": 3.2,
        },
    ]

    assert [p["id"] for p in sort_places(places, "nearest", has_current_position=False)] == ["a", "c", "b"]
    assert [p["id"] for p in sort_places(places, "nearest", has_current_position=True)] == ["b", "c", "a"]
    assert [p["id"] for p in sort_places(places, "shortest_detour")] == ["b", "c", "a"]
    assert [p["id"] for p in sort_places(places, "cheapest")] == ["c", "b", "a"]
    assert [p["id"] for p in sort_places(places, "highest_rated")] == ["b", "c", "a"]


def test_api_validation_and_upstream_failure():
    geo_service.cache._store.clear()

    with TestClient(app) as client:
        # Invalid coordinates
        bad_route = client.post(
            "/api/geo/route",
            json={"origin": {"lat": 95.0, "lon": 77.0}, "destination": {"lat": 28.6, "lon": 77.2}},
        )
        assert bad_route.status_code == 400

        bad_stops = client.post(
            "/api/geo/stops",
            json={"route_coordinates": [[28.0, 77.0]], "search_radius_km": 3.0},
        )
        assert bad_stops.status_code == 400

        # Mocked upstream timeout / failure returns clear error (504 / 502), never fake data
        with patch("httpx.AsyncClient.get", side_effect=httpx.ConnectTimeout("Simulated timeout")):
            fail_search = client.get("/api/geo/search", params={"q": "Mathura"})
            assert fail_search.status_code == 504
            detail = fail_search.json()["detail"]
            assert detail["available"] is False
            assert detail["service"] == "nominatim"

            fail_route = client.post(
                "/api/geo/route",
                json={
                    "origin": {"lat": 27.4924, "lon": 77.6737},
                    "destination": {"lat": 28.6139, "lon": 77.2090},
                },
            )
            assert fail_route.status_code == 504
            assert fail_route.json()["detail"]["available"] is False

        with patch("httpx.AsyncClient.post", side_effect=httpx.ConnectError("Simulated Overpass outage")):
            fail_stops = client.post(
                "/api/geo/stops",
                json={
                    "route_coordinates": [[27.4924, 77.6737], [28.6139, 77.2090]],
                    "search_radius_km": 3.0,
                    "categories": ["petrol_pumps", "restaurants"],
                },
            )
            assert fail_stops.status_code == 502
            assert fail_stops.json()["detail"]["available"] is False
            assert fail_stops.json()["detail"]["service"] == "overpass"

        # Single-GPS nearby stop query succeeds with mocked Overpass and respects safe_priority sorting
        mock_overpass_resp = httpx.Response(
            status_code=200,
            json={
                "elements": [
                    {
                        "type": "node",
                        "id": 901,
                        "lat": 27.495,
                        "lon": 77.674,
                        "tags": {"amenity": "fuel", "name": "NH Highway Fuel"},
                    },
                    {
                        "type": "node",
                        "id": 902,
                        "lat": 27.496,
                        "lon": 77.675,
                        "tags": {"highway": "rest_area", "name": "Yamuna Rest Area"},
                    },
                    {
                        "type": "node",
                        "id": 903,
                        "lat": 27.494,
                        "lon": 77.673,
                        "tags": {"amenity": "parking", "name": "Public Truck Layby"},
                    },
                    {
                        "type": "node",
                        "id": 904,
                        "lat": 27.494,
                        "lon": 77.673,
                        "tags": {"amenity": "parking", "access": "private", "name": "Private Lot"},
                    },
                ]
            },
        )
        with patch("httpx.AsyncClient.post", return_value=mock_overpass_resp):
            gps_stops = client.post(
                "/api/geo/stops",
                json={
                    "current_position": {"lat": 27.4924, "lon": 77.6737},
                    "search_radius_km": 5.0,
                    "categories": ["rest_areas", "parking_areas", "petrol_pumps"],
                    "sort_by": "safe_priority",
                    "limit": 10,
                },
            )
            assert gps_stops.status_code == 200, gps_stops.text
            gdata = gps_stops.json()
            assert gdata["search_mode"] == "gps_nearby"
            names = [p["name"] for p in gdata["places"]]
            assert "Yamuna Rest Area" in names
            assert "Public Truck Layby" in names
            assert "Private Lot" not in names  # private parking excluded
            assert gdata["places"][0]["source_label"] == "OpenStreetMap-listed"
            assert gdata["places"][0]["verified"] is False
            assert gdata["places"][0]["distance_from_current_km"] is not None


def test_live_mathura_to_new_delhi():
    geo_service.cache._store.clear()

    with TestClient(app) as client:
        # 1. Geocode Origin: Mathura, India
        r_origin = client.get("/api/geo/search", params={"q": "Mathura, India", "limit": 3})
        assert r_origin.status_code == 200, r_origin.text
        origin_data = r_origin.json()
        assert origin_data["count"] >= 1
        origin_place = origin_data["results"][0]
        print(f"ORIGIN GEOCODE: {origin_place['display_name']} -> ({origin_place['lat']}, {origin_place['lon']})")

        # 2. Geocode Destination: New Delhi, India
        r_dest = client.get("/api/geo/search", params={"q": "New Delhi, India", "limit": 3})
        assert r_dest.status_code == 200, r_dest.text
        dest_data = r_dest.json()
        assert dest_data["count"] >= 1
        dest_place = dest_data["results"][0]
        print(f"DEST GEOCODE  : {dest_place['display_name']} -> ({dest_place['lat']}, {dest_place['lon']})")

        # 3. Compute OSRM Route
        r_route = client.post(
            "/api/geo/route",
            json={
                "origin": {"lat": origin_place["lat"], "lon": origin_place["lon"]},
                "destination": {"lat": dest_place["lat"], "lon": dest_place["lon"]},
            },
        )
        assert r_route.status_code == 200, r_route.text
        route_data = r_route.json()
        assert route_data["distance_km"] > 100.0
        assert route_data["duration_minutes"] > 60.0
        assert len(route_data["route_coordinates"]) > 50
        print(
            f"OSRM ROUTE    : {route_data['distance_km']} km | "
            f"{route_data['duration_minutes']} min | "
            f"{route_data['waypoint_count']} waypoints"
        )

        # 4. Find Nearby Stops along corridor
        r_stops = client.post(
            "/api/geo/stops",
            json={
                "route_coordinates": route_data["route_coordinates"],
                "search_radius_km": 3.0,
                "categories": [
                    "hotels",
                    "petrol_pumps",
                    "restaurants",
                    "convenience_stores",
                    "rest_areas",
                ],
                "current_position": {"lat": origin_place["lat"], "lon": origin_place["lon"]},
                "sort_by": "shortest_detour",
                "limit": 30,
            },
        )
        assert r_stops.status_code == 200, r_stops.text
        stops_data = r_stops.json()
        assert stops_data["count"] > 0, "Expected real OSM places along Mathura -> New Delhi corridor"
        print(
            f"OVERPASS STOPS: returned {stops_data['count']} (of {stops_data['total_found']} found) | "
            f"rated={stops_data['comparable_rating_count']} | priced={stops_data['comparable_price_count']}"
        )
        for sample in stops_data["places"][:5]:
            print(
                f"  - [{sample['category_label']}] {sample['name']} | "
                f"route_dist={sample['distance_from_route_km']} km | "
                f"detour={sample['estimated_detour_km']} km | "
                f"curr_dist={sample['distance_from_current_km']} km | "
                f"rating={sample['rating']} | price={sample['price']}"
            )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Also run live external API tests.")
    args = parser.parse_args()

    test_haversine_and_detour()
    test_osm_parsing_and_honest_metadata()
    test_sorting_modes()
    test_api_validation_and_upstream_failure()
    print("STAGE 2 UNIT & FAILURE TESTS PASSED")

    if args.live:
        test_live_mathura_to_new_delhi()
        print("STAGE 2 LIVE INTEGRATION TESTS PASSED")


if __name__ == "__main__":
    main()
