"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Circle, CircleMarker, MapContainer, Marker, Polygon, Polyline, Popup, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { parseGeofenceArea } from "../lib/geofences";
import { interpolateMarker, type MarkerPosition } from "../lib/marker-interpolation";
import GoogleTrackerMap from "./GoogleTrackerMap";

export type MapVehicle = {
  id: number;
  latitude: number;
  longitude: number;
  label: string;
  course?: number;
  state?: "moving" | "parked" | "idle" | "offline" | "stale" | "unknown";
  popup: ReactNode;
};

export type TrackerMapProps = {
  latitude: number;
  longitude: number;
  name: string;
  course?: number;
  state?: "moving" | "static" | "offline";
  route?: Array<[number, number]>;
  fitRoute?: boolean;
  followPosition?: boolean;
  draftPoints?: Array<[number, number]>;
  geofenceAreas?: string[];
  showVehicleMarker?: boolean;
  onMapClick?: (latitude: number, longitude: number) => void;
  vehicles?: MapVehicle[];
  focusDeviceId?: number;
  focusRequest?: number;
  onVehicleMarkerClick?: (deviceId: number) => void;
  layerSelector?: boolean;
};

type Props = TrackerMapProps;

type BaseLayer = "streets" | "satellite";

const cartoApiKey = process.env.NEXT_PUBLIC_CARTO_API_KEY?.trim();
const cartoKeyQuery = cartoApiKey ? `?key=${encodeURIComponent(cartoApiKey)}` : "";
const cartoAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, &copy; <a href="https://carto.com/attributions">CARTO</a>';
const osmAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';

function BaseLayerSelector({ layer, onChange }: { layer: BaseLayer; onChange: (layer: BaseLayer) => void }) {
  const controlRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const control = controlRef.current;
    if (!control) return;
    L.DomEvent.disableClickPropagation(control);
    L.DomEvent.disableScrollPropagation(control);
    const handleClick = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLButtonElement)) return;
      const selected = event.target.dataset.layer;
      if (selected === "streets" || selected === "satellite") onChange(selected);
    };
    control.addEventListener("click", handleClick);
    return () => {
      control.removeEventListener("click", handleClick);
      L.DomEvent.off(control);
    };
  }, [onChange]);

  return (
    <div className="leaflet-top leaflet-right">
      <div ref={controlRef} className="leaflet-control map-layer-selector" role="group" aria-label="Camada do mapa">
        <button type="button" data-layer="streets" aria-pressed={layer === "streets"}>Ruas</button>
        <button type="button" data-layer="satellite" aria-pressed={layer === "satellite"}>Satélite</button>
      </div>
    </div>
  );
}

function FocusPosition({ latitude, longitude }: Pick<Props, "latitude" | "longitude">) {
  const map = useMap();
  useEffect(() => {
    map.setView([latitude, longitude], map.getZoom(), { animate: true });
  }, [latitude, longitude, map]);
  return null;
}

function FitRoute({
  route,
  enabled,
}: {
  route: Array<[number, number]>;
  enabled: boolean;
}) {
  const map = useMap();
  useEffect(() => {
    if (!enabled || route.length === 0) return;
    const bounds = L.latLngBounds(route);
    if (!bounds.isValid()) return;
    if (route.length === 1) {
      map.setView(route[0], 16, { animate: true });
      return;
    }
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16, animate: true });
  }, [enabled, map, route]);
  return null;
}

function MapClickHandler({ onMapClick }: { onMapClick?: Props["onMapClick"] }) {
  useMapEvents({
    click(event) {
      onMapClick?.(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}

function getVehicleIcon(state: MapVehicle["state"], label: string, course = 0) {
  const markerState = state === "moving"
    ? "moving"
    : state === "idle"
      ? "idle"
      : state === "offline" || state === "stale" || state === "unknown"
        ? "offline"
        : "parked";
  const markerSymbol = markerState === "moving"
    ? "▲"
    : markerState === "idle"
      ? "II"
      : markerState === "offline"
        ? "!"
        : "P";
  const stateLabel = markerState === "moving"
    ? "Em movimento"
    : markerState === "parked"
      ? "Parado"
      : markerState === "idle"
        ? "Ocioso"
        : "Sem estado fiável";
  const safeCourse = markerState === "moving" && Number.isFinite(course) ? course : 0;
  return L.divIcon({
    className: "vehicle-marker",
    html: `<div class="vehicle-marker-inner ${markerState}" style="transform: rotate(${safeCourse}deg)">
      <span class="vehicle-marker-symbol">${markerSymbol}</span>
    </div><span class="vehicle-marker-label"><strong>${escapeHtml(label)}</strong><small>${stateLabel}</small></span>`,
    iconSize: [112, 62],
    iconAnchor: [56, 31],
  });
}

function FocusVehicle({
  deviceId,
  request,
  markerRefs,
}: {
  deviceId?: number;
  request?: number;
  markerRefs: React.MutableRefObject<Map<number, L.Marker>>;
}) {
  const map = useMap();
  useEffect(() => {
    if (!deviceId || !request) return;
    const marker = markerRefs.current.get(deviceId);
    if (!marker) return;
    map.flyTo(marker.getLatLng(), Math.max(map.getZoom(), 16), { animate: true });
    marker.openPopup();
  }, [deviceId, map, markerRefs, request]);
  return null;
}

function AnimatedVehicleMarker({
  vehicle,
  markerRefs,
  onVehicleMarkerClick,
}: {
  vehicle: MapVehicle;
  markerRefs: React.MutableRefObject<Map<number, L.Marker>>;
  onVehicleMarkerClick?: Props["onVehicleMarkerClick"];
}) {
  const marker = useRef<L.Marker | null>(null);
  const initialPosition = useRef<[number, number]>([vehicle.latitude, vehicle.longitude]);
  const displayed = useRef<MarkerPosition>({
    latitude: vehicle.latitude,
    longitude: vehicle.longitude,
    course: typeof vehicle.course === "number" && Number.isFinite(vehicle.course) ? vehicle.course : 0,
  });
  const icon = useMemo(
    () => getVehicleIcon(vehicle.state, vehicle.label, displayed.current.course),
    [vehicle.state, vehicle.label],
  );

  useEffect(() => {
    const target: MarkerPosition = {
      latitude: vehicle.latitude,
      longitude: vehicle.longitude,
      course: typeof vehicle.course === "number" && Number.isFinite(vehicle.course)
        ? vehicle.course
        : displayed.current.course,
    };
    const start = displayed.current;
    let frame = 0;
    const started = performance.now();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animate = (time: number) => {
      const progress = reducedMotion ? 1 : Math.min(1, (time - started) / 1000);
      displayed.current = interpolateMarker(start, target, progress);
      marker.current?.setLatLng([displayed.current.latitude, displayed.current.longitude]);
      const inner = marker.current?.getElement()?.querySelector<HTMLElement>(".vehicle-marker-inner");
      if (inner) inner.style.transform = `rotate(${vehicle.state === "moving" ? displayed.current.course : 0}deg)`;
      if (progress < 1) frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [vehicle.latitude, vehicle.longitude, vehicle.course, vehicle.state]);

  return (
    <Marker
      position={initialPosition.current}
      icon={icon}
      ref={(instance) => {
        marker.current = instance;
        if (instance) markerRefs.current.set(vehicle.id, instance);
        else markerRefs.current.delete(vehicle.id);
      }}
      eventHandlers={{ click: () => onVehicleMarkerClick?.(vehicle.id) }}
    >
      <Popup>{vehicle.popup}</Popup>
    </Marker>
  );
}

function LeafletTrackerMap({
  latitude,
  longitude,
  name,
  course = 0,
  state = "static",
  route = [],
  fitRoute = false,
  followPosition = true,
  draftPoints = [],
  geofenceAreas = [],
  showVehicleMarker = true,
  onMapClick,
  vehicles,
  focusDeviceId,
  focusRequest,
  onVehicleMarkerClick,
  layerSelector = false,
}: Props) {
  const markerRefs = useRef(new Map<number, L.Marker>());
  const [baseLayer, setBaseLayer] = useState<BaseLayer>("streets");
  const icon = getVehicleIcon(
    state === "static" ? "parked" : state,
    name,
    course,
  );

  return (
    <MapContainer
      center={[latitude, longitude]}
      zoom={17}
      scrollWheelZoom
      className="tracker-map"
    >
      {!layerSelector ? (
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          maxZoom={19}
        />
      ) : baseLayer === "streets" && cartoApiKey ? (
        <TileLayer
          attribution={cartoAttribution}
          url={`https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png${cartoKeyQuery}`}
          maxZoom={20}
        />
      ) : baseLayer === "streets" ? (
        <TileLayer
          attribution={osmAttribution}
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          maxZoom={19}
        />
      ) : (
        <>
          <TileLayer
            attribution='Tiles &copy; Esri'
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            maxZoom={19}
          />
          {cartoApiKey && (
            <TileLayer
              attribution={cartoAttribution}
              url={`https://basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png${cartoKeyQuery}`}
              maxZoom={19}
            />
          )}
        </>
      )}
      {layerSelector && <BaseLayerSelector layer={baseLayer} onChange={setBaseLayer} />}
      {route.length > 1 && (
        <Polyline
          positions={route}
          pathOptions={{
            color: "#c51d29",
            weight: 5,
            opacity: 0.9,
            lineCap: "round",
            lineJoin: "round",
          }}
        />
      )}
      {draftPoints.map((point, index) => (
        <CircleMarker
          key={`route-point-${index}`}
          center={point}
          radius={5}
          pathOptions={{ color: "#ffffff", weight: 2, fillColor: "#c51d29", fillOpacity: 1 }}
        />
      ))}
      {geofenceAreas.map((area, index) => {
        const parsed = parseGeofenceArea(area);
        if (!parsed) return null;
        if (parsed.type === "circle") {
          return (
            <Circle
              key={`${area}-${index}`}
              center={parsed.center}
              radius={parsed.radius}
              pathOptions={{ color: "#c51d29", fillColor: "#c51d29", fillOpacity: 0.12, weight: 2 }}
            />
          );
        }

        return (
          <Polygon
            key={`${area}-${index}`}
            positions={parsed.points}
            pathOptions={{ color: "#c51d29", fillColor: "#c51d29", fillOpacity: 0.12, weight: 2 }}
          />
        );
      })}
      {fitRoute && <FitRoute route={route} enabled={fitRoute} />}
      {followPosition && <FocusPosition latitude={latitude} longitude={longitude} />}
      <MapClickHandler onMapClick={onMapClick} />
      {vehicles !== undefined && vehicles.map((vehicle) => (
        <AnimatedVehicleMarker
          key={vehicle.id}
          vehicle={vehicle}
          markerRefs={markerRefs}
          onVehicleMarkerClick={onVehicleMarkerClick}
        />
      ))}
      {vehicles !== undefined && (
        <FocusVehicle
          deviceId={focusDeviceId}
          request={focusRequest}
          markerRefs={markerRefs}
        />
      )}
      {vehicles === undefined && showVehicleMarker && (
        <Marker position={[latitude, longitude]} icon={icon}>
          <Popup>
            <strong>{name}</strong>
          </Popup>
        </Marker>
      )}
    </MapContainer>
  );
}

export default function TrackerMap(props: Props) {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim();
  if (!props.layerSelector || !apiKey) return <LeafletTrackerMap {...props} />;
  return <GoogleTrackerMap {...props} apiKey={apiKey} fallback={<LeafletTrackerMap {...props} />} />;
}
