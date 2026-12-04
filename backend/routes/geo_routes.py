"""
backend/routes/geo_routes.py
============================
FastAPI endpoints for geocoding, OSRM routing, and Overpass corridor stop recommendations.
"""

from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from backend.services.geo_service import (
    GeoService,
    GeoValidationError,
    UpstreamServiceError,
)

router = APIRouter(prefix="/api/geo", tags=["geo"])
geo_service = GeoService()


class CoordinatesModel(BaseModel):
    lat: float
    lon: float


class RouteRequest(BaseModel):
    origin: CoordinatesModel
    destination: CoordinatesModel


class StopsRequest(BaseModel):
    route_coordinates: Optional[List[List[float]]] = None
    search_radius_km: float = Field(default=3.0, gt=0.0, le=25.0)
    categories: Optional[List[str]] = None
    current_position: Optional[CoordinatesModel] = None
    sort_by: str = "nearest"
    limit: int = Field(default=40, ge=1, le=100)


@router.get("/search")
async def search_locations(
    q: str = Query(..., min_length=2, description="Location query string"),
    limit: int = Query(default=5, ge=1, le=10),
):
    try:
        return await geo_service.search_location(q, limit=limit)
    except GeoValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except UpstreamServiceError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"message": exc.message, "service": exc.service, "available": False},
        ) from exc


@router.post("/route")
async def compute_route(payload: RouteRequest):
    try:
        return await geo_service.get_route(
            origin_lat=payload.origin.lat,
            origin_lon=payload.origin.lon,
            dest_lat=payload.destination.lat,
            dest_lon=payload.destination.lon,
        )
    except GeoValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except UpstreamServiceError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"message": exc.message, "service": exc.service, "available": False},
        ) from exc


@router.post("/stops")
async def get_recommended_stops(payload: StopsRequest):
    try:
        curr_lat = payload.current_position.lat if payload.current_position else None
        curr_lon = payload.current_position.lon if payload.current_position else None
        return await geo_service.find_stops_along_route(
            route_coordinates=payload.route_coordinates,
            search_radius_km=payload.search_radius_km,
            categories=payload.categories,
            current_lat=curr_lat,
            current_lon=curr_lon,
            sort_by=payload.sort_by,
            limit=payload.limit,
        )
    except GeoValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except UpstreamServiceError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"message": exc.message, "service": exc.service, "available": False},
        ) from exc
