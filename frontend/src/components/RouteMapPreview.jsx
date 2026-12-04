import React, { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import { Maximize2 } from "lucide-react";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import { formatDistanceKm, formatDurationMinutes } from "../utils/formatters";

export const CATEGORY_PIN_META = {
  hotels: { color: "#818cf8", code: "H", label: "Hotels" },
  petrol_pumps: { color: "#f59e0b", code: "F", label: "Petrol Pumps" },
  restaurants: { color: "#10b981", code: "R", label: "Restaurants" },
  convenience_stores: { color: "#38bdf8", code: "C", label: "Convenience" },
  rest_areas: { color: "#14b8a6", code: "P", label: "Rest Areas" },
  parking_areas: { color: "#a78bfa", code: "PK", label: "Parking Areas" },
};

function createPinIcon(colorHex, labelText = "", highlighted = false) {
  const size = highlighted ? 30 : 24;
  const ring = highlighted ? "box-shadow:0 0 0 3px #f8fafc,0 3px 10px rgba(0,0,0,0.6);" : "box-shadow:0 2px 6px rgba(0,0,0,0.45);";
  return L.divIcon({
    className: "custom-map-pin",
    html: `<div style="display:flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:9999px;background:${colorHex};border:2px solid #070b14;color:#070b14;font-weight:700;font-size:${highlighted ? 11 : 10}px;${ring}">${labelText}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function MapController({
  coordinates,
  origin,
  destination,
  currentPosition,
  stops,
  focusedStop,
  fitTrigger,
}) {
  const map = useMap();
  const hasCenteredGpsRef = useRef(false);

  useEffect(() => {
    if (coordinates && coordinates.length > 1) {
      const bounds = L.latLngBounds(coordinates);
      map.fitBounds(bounds, { padding: [32, 32] });
    } else if (origin && destination) {
      map.fitBounds(
        L.latLngBounds([
          [origin.lat, origin.lon],
          [destination.lat, destination.lon],
        ]),
        { padding: [40, 40] }
      );
    } else if (currentPosition && stops && stops.length > 0) {
      const pts = [[currentPosition.lat, currentPosition.lon]];
      for (const s of stops.slice(0, 8)) {
        if (Number.isFinite(s.lat) && Number.isFinite(s.lon)) {
          pts.push([s.lat, s.lon]);
        }
      }
      map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 14 });
      hasCenteredGpsRef.current = true;
    } else if (currentPosition) {
      if (!hasCenteredGpsRef.current || fitTrigger > 0) {
        map.setView([currentPosition.lat, currentPosition.lon], 13);
        hasCenteredGpsRef.current = true;
      }
    }
  }, [map, coordinates, origin, destination, currentPosition, stops, fitTrigger]);

  useEffect(() => {
    if (focusedStop && Number.isFinite(focusedStop.lat) && Number.isFinite(focusedStop.lon)) {
      map.flyTo([focusedStop.lat, focusedStop.lon], Math.max(map.getZoom(), 13), {
        duration: 0.6,
      });
    }
  }, [map, focusedStop]);

  return null;
}

export default function RouteMapPreview({
  routeCoordinates = [],
  origin = null,
  destination = null,
  currentPosition = null,
  stops = [],
  distanceKm = null,
  durationMinutes = null,
  focusedStopId = null,
  heightClass = "h-80",
  showLegend = true,
}) {
  const [fitTrigger, setFitTrigger] = React.useState(0);
  const markerRefs = useRef({});

  const originIcon = useMemo(() => createPinIcon("#2dd4bf", "A", true), []);
  const destIcon = useMemo(() => createPinIcon("#fb7185", "B", true), []);
  const gpsIcon = useMemo(() => createPinIcon("#60a5fa", "GPS", true), []);

  const stopIcons = useMemo(() => {
    const map = {};
    for (const [cat, meta] of Object.entries(CATEGORY_PIN_META)) {
      map[cat] = {
        normal: createPinIcon(meta.color, meta.code, false),
        focused: createPinIcon(meta.color, meta.code, true),
      };
    }
    return map;
  }, []);

  const focusedStop = useMemo(
    () => stops.find((s) => s.id === focusedStopId) || null,
    [stops, focusedStopId]
  );

  useEffect(() => {
    if (focusedStopId && markerRefs.current[focusedStopId]) {
      markerRefs.current[focusedStopId].openPopup();
    }
  }, [focusedStopId]);

  const defaultCenter = origin
    ? [origin.lat, origin.lon]
    : currentPosition
    ? [currentPosition.lat, currentPosition.lon]
    : [28.05, 77.45];

  return (
    <div className="overflow-hidden rounded-xl border border-slate-800 bg-navy-900">
      <div className={`relative ${heightClass}`}>
        {/* Route Distance / Duration Badge */}
        {(distanceKm != null || durationMinutes != null) && (
          <div className="pointer-events-none absolute left-14 top-3 z-[400] flex flex-wrap items-center gap-2 rounded-lg border border-slate-700/90 bg-navy-950/90 px-3 py-1.5 text-xs shadow-lg backdrop-blur">
            {distanceKm != null && (
              <span className="font-mono font-semibold text-teal-300">
                {formatDistanceKm(distanceKm)}
              </span>
            )}
            {distanceKm != null && durationMinutes != null && (
              <span className="text-slate-600">|</span>
            )}
            {durationMinutes != null && (
              <span className="font-mono text-slate-200">
                Est. {formatDurationMinutes(durationMinutes)}
              </span>
            )}
          </div>
        )}

        {/* Fit Route / Center GPS Button */}
        {(routeCoordinates.length > 1 || (origin && destination) || currentPosition) && (
          <button
            type="button"
            onClick={() => setFitTrigger((c) => c + 1)}
            title={
              routeCoordinates.length > 1 || (origin && destination)
                ? "Fit route to screen"
                : "Center on GPS & nearby stops"
            }
            className="absolute right-3 top-3 z-[400] inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-950/90 px-2.5 py-1.5 text-xs font-medium text-slate-200 shadow-lg backdrop-blur hover:border-teal-500/50 hover:text-teal-200"
          >
            <Maximize2 className="h-3.5 w-3.5 text-teal-400" />
            {routeCoordinates.length > 1 || (origin && destination) ? "Fit Route" : "Center Map"}
          </button>
        )}

        <MapContainer
          center={defaultCenter}
          zoom={currentPosition && !origin ? 13 : 7}
          scrollWheelZoom={true}
          className="h-full w-full"
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          <MapController
            coordinates={routeCoordinates}
            origin={origin}
            destination={destination}
            currentPosition={currentPosition}
            stops={stops}
            focusedStop={focusedStop}
            fitTrigger={fitTrigger}
          />

          {routeCoordinates.length > 1 && (
            <Polyline
              positions={routeCoordinates}
              pathOptions={{ color: "#14b8a6", weight: 4.5, opacity: 0.92 }}
            />
          )}

          {origin && (
            <Marker position={[origin.lat, origin.lon]} icon={originIcon}>
              <Popup>
                <div className="text-xs font-semibold text-teal-300">Origin</div>
                <div className="text-[11px] text-slate-200">{origin.display_name || "Start"}</div>
              </Popup>
            </Marker>
          )}

          {destination && (
            <Marker position={[destination.lat, destination.lon]} icon={destIcon}>
              <Popup>
                <div className="text-xs font-semibold text-rose-300">Destination</div>
                <div className="text-[11px] text-slate-200">{destination.display_name || "End"}</div>
              </Popup>
            </Marker>
          )}

          {currentPosition && (
            <Marker position={[currentPosition.lat, currentPosition.lon]} icon={gpsIcon}>
              <Popup>
                <div className="text-xs font-semibold text-blue-300">Current GPS Location</div>
                <div className="font-mono text-[11px] text-slate-300">
                  {currentPosition.lat.toFixed(4)}, {currentPosition.lon.toFixed(4)}
                </div>
              </Popup>
            </Marker>
          )}

          {stops.map((stop) => {
            const iconSet = stopIcons[stop.category] || stopIcons.rest_areas;
            const isFocused = stop.id === focusedStopId;
            return (
              <Marker
                key={stop.id}
                position={[stop.lat, stop.lon]}
                icon={isFocused ? iconSet.focused : iconSet.normal}
                ref={(ref) => {
                  if (ref) markerRefs.current[stop.id] = ref;
                }}
              >
                <Popup>
                  <div className="min-w-[180px] space-y-1">
                    <div className="text-xs font-semibold text-slate-100">{stop.name}</div>
                    <div className="text-[11px] font-medium text-teal-300">{stop.category_label}</div>
                    <div className="font-mono text-[11px] text-slate-300">
                      Route dist: {formatDistanceKm(stop.distance_from_route_km)}
                    </div>
                    <div className="font-mono text-[11px] text-slate-300">
                      Detour: +{formatDistanceKm(stop.estimated_detour_km)}
                    </div>
                    {stop.distance_from_current_km != null && (
                      <div className="font-mono text-[11px] text-sky-300">
                        From GPS: {formatDistanceKm(stop.distance_from_current_km)}
                      </div>
                    )}
                    <div className="text-[10px] text-slate-400">
                      {stop.source_label || "OpenStreetMap-listed"}
                    </div>
                    {stop.opening_hours && (
                      <div className="text-[11px] text-slate-300">Hours: {stop.opening_hours}</div>
                    )}
                    {stop.rating != null && (
                      <div className="text-[11px] text-amber-300">Rating: {stop.rating} / 5</div>
                    )}
                    {(stop.price_label || stop.price != null) && (
                      <div className="text-[11px] text-emerald-300">
                        Price: {stop.price_label || stop.price}
                      </div>
                    )}
                    <a
                      href={stop.navigation_url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1 inline-block text-[11px] font-semibold text-teal-300 underline"
                    >
                      Navigate in Google Maps →
                    </a>
                  </div>
                </Popup>
              </Marker>
            );
          })}
        </MapContainer>
      </div>

      {showLegend && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-800 bg-navy-950/70 px-3 py-2 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-teal-400" /> Origin (A)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-400" /> Destination (B)
          </span>
          {currentPosition && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-blue-400" /> GPS
            </span>
          )}
          {Object.entries(CATEGORY_PIN_META).map(([key, meta]) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              <span
                className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full text-[9px] font-bold text-navy-950"
                style={{ backgroundColor: meta.color }}
              >
                {meta.code}
              </span>
              {meta.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
