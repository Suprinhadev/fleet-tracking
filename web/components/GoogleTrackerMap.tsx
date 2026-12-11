"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AdvancedMarker, APIProvider, Circle, InfoWindow, Map, Polygon, Polyline,
  useAdvancedMarkerRef, useMap,
} from "@vis.gl/react-google-maps";
import { parseGeofenceArea } from "../lib/geofences";
import { interpolateMarker, type MarkerPosition } from "../lib/marker-interpolation";
import type { MapVehicle, TrackerMapProps } from "./TrackerMap";

declare global {
  interface Window {
    gm_authFailure?: () => void;
  }
}

type GoogleLayer = "roadmap" | "satellite" | "hybrid";
const markerLibraries: "marker"[] = ["marker"];
let authenticationFailed = false;

function MapCamera({ latitude, longitude, followPosition, route, fitRoute, focusDeviceId, focusRequest, vehicles, onFocus }: TrackerMapProps & { onFocus: (id: number) => void }) {
  const map = useMap();
  const vehiclesRef = useRef(vehicles);
  vehiclesRef.current = vehicles;
  useEffect(() => {
    if (map && followPosition !== false) map.panTo({ lat: latitude, lng: longitude });
  }, [map, latitude, longitude, followPosition]);
  useEffect(() => {
    if (!map || !fitRoute || !route?.length) return;
    if (route.length === 1) {
      map.setCenter({ lat: route[0][0], lng: route[0][1] });
      map.setZoom(16);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    route.forEach(([lat, lng]) => bounds.extend({ lat, lng }));
    const listener = google.maps.event.addListenerOnce(map, "idle", () => {
      const zoom = map.getZoom();
      if (zoom !== undefined && zoom > 16) map.setZoom(16);
    });
    map.fitBounds(bounds, 40);
    return () => google.maps.event.removeListener(listener);
  }, [map, route, fitRoute]);
  useEffect(() => {
    if (!map || !focusDeviceId || !focusRequest) return;
    const vehicle = vehiclesRef.current?.find((item) => item.id === focusDeviceId);
    if (!vehicle) return;
    map.panTo({ lat: vehicle.latitude, lng: vehicle.longitude });
    map.setZoom(Math.max(map.getZoom() ?? 16, 16));
    onFocus(vehicle.id);
  }, [map, focusDeviceId, focusRequest, onFocus]);
  return null;
}

function VehicleMarker({ vehicle, open, onClick, onClose }: {
  vehicle: MapVehicle;
  open: boolean;
  onClick: () => void;
  onClose: () => void;
}) {
  const [ref, marker] = useAdvancedMarkerRef();
  const [position, setPosition] = useState<MarkerPosition>({
    latitude: vehicle.latitude, longitude: vehicle.longitude,
    course: typeof vehicle.course === "number" && Number.isFinite(vehicle.course) ? vehicle.course : 0,
  });
  const displayed = useRef(position);
  useEffect(() => {
    const start = displayed.current;
    const target = {
      latitude: vehicle.latitude, longitude: vehicle.longitude,
      course: typeof vehicle.course === "number" && Number.isFinite(vehicle.course) ? vehicle.course : start.course,
    };
    const started = performance.now();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    const animate = (time: number) => {
      const progress = reducedMotion ? 1 : Math.min(1, (time - started) / 1000);
      displayed.current = interpolateMarker(start, target, progress);
      setPosition(displayed.current);
      if (progress < 1) frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [vehicle.latitude, vehicle.longitude, vehicle.course]);
  const state = vehicle.state === "moving" ? "moving" : vehicle.state === "idle" ? "idle"
    : vehicle.state === "parked" ? "parked" : "offline";
  const label = state === "moving" ? "Em movimento" : state === "idle" ? "Ocioso"
    : state === "parked" ? "Parado" : "Sem estado fiável";
  return (
    <>
      <AdvancedMarker ref={ref} position={{ lat: position.latitude, lng: position.longitude }}
        anchorLeft="-50%" anchorTop="-50%" title={`${vehicle.label}: ${label}`} onClick={onClick}>
        <div className="google-vehicle-marker">
          <div className={`vehicle-marker-inner ${state}`} style={{ transform: `rotate(${state === "moving" ? position.course : 0}deg)` }}>
            <span className="vehicle-marker-symbol">{state === "moving" ? "▲" : state === "idle" ? "II" : state === "parked" ? "P" : "!"}</span>
          </div>
          <span className="vehicle-marker-label"><strong>{vehicle.label}</strong><small>{label}</small></span>
        </div>
      </AdvancedMarker>
      {open && marker && <InfoWindow anchor={marker} onClose={onClose}>{vehicle.popup}</InfoWindow>}
    </>
  );
}

function GoogleMapContent(props: TrackerMapProps) {
  const [layer, setLayer] = useState<GoogleLayer>("roadmap");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hasMouse, setHasMouse] = useState(false);
  useEffect(() => {
    const pointer = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
    const updatePointer = () => setHasMouse(pointer.matches);
    updatePointer();
    pointer.addEventListener("change", updatePointer);
    return () => pointer.removeEventListener("change", updatePointer);
  }, []);
  const route = props.route ?? [];
  const vehicles = props.vehicles ?? (props.showVehicleMarker === false ? [] : [{
    id: 0, latitude: props.latitude, longitude: props.longitude, label: props.name,
    course: props.course, state: !props.state || props.state === "static" ? "parked" as const : props.state,
    popup: <strong>{props.name}</strong>,
  }]);
  return (
    <div className="tracker-map google-tracker-map">
      <Map defaultCenter={{ lat: props.latitude, lng: props.longitude }} defaultZoom={17}
        mapId="DEMO_MAP_ID" mapTypeId={layer} mapTypeControl={false} streetViewControl={false}
        gestureHandling={hasMouse ? "greedy" : "auto"}
        onClick={(event) => {
          if (event.detail.latLng) props.onMapClick?.(event.detail.latLng.lat, event.detail.latLng.lng);
        }}>
        <MapCamera {...props} onFocus={setSelectedId} />
        {route.length > 1 && <Polyline path={route.map(([lat, lng]) => ({ lat, lng }))}
          strokeColor="#c51d29" strokeWeight={5} strokeOpacity={0.9} />}
        {(props.draftPoints ?? []).map(([lat, lng], index) => (
          <Circle key={index} center={{ lat, lng }} radius={3} strokeColor="#fff" strokeWeight={2} fillColor="#c51d29" fillOpacity={1} />
        ))}
        {(props.geofenceAreas ?? []).map((area, index) => {
          const parsed = parseGeofenceArea(area);
          if (!parsed) return null;
          const options = { strokeColor: "#c51d29", strokeWeight: 2, fillColor: "#c51d29", fillOpacity: 0.12 };
          return parsed.type === "circle"
            ? <Circle key={`${area}-${index}`} {...options} center={{ lat: parsed.center[0], lng: parsed.center[1] }} radius={parsed.radius} />
            : <Polygon key={`${area}-${index}`} {...options} paths={parsed.points.map(([lat, lng]) => ({ lat, lng }))} />;
        })}
        {vehicles.map((vehicle) => (
          <VehicleMarker key={vehicle.id} vehicle={vehicle} open={selectedId === vehicle.id}
            onClick={() => { setSelectedId(vehicle.id); props.onVehicleMarkerClick?.(vehicle.id); }}
            onClose={() => setSelectedId(null)} />
        ))}
      </Map>
      {props.layerSelector && (
        <div className="map-layer-selector google-map-layer-selector" role="group" aria-label="Camada do mapa">
          {([["roadmap", "Ruas"], ["satellite", "Satélite"], ["hybrid", "Híbrido"]] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={layer === value} onClick={() => setLayer(value)}>{label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function GoogleTrackerMap({ apiKey, fallback, ...props }: TrackerMapProps & { apiKey: string; fallback: ReactNode }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(authenticationFailed);
  useEffect(() => {
    const previous = window.gm_authFailure;
    const onFailure = () => {
      authenticationFailed = true;
      console.error("Google Maps: autenticação ou quota indisponível; a usar Leaflet.");
      setFailed(true);
      previous?.();
    };
    window.gm_authFailure = onFailure;
    const timeout = window.setTimeout(() => {
      if (!loaded) {
        console.error("Google Maps: carregamento excedeu o tempo limite; a usar Leaflet.");
        setFailed(true);
      }
    }, 15000);
    return () => {
      window.clearTimeout(timeout);
      if (window.gm_authFailure === onFailure) window.gm_authFailure = previous;
    };
  }, [loaded]);
  if (failed) return fallback;
  return (
    <>
      {!loaded && fallback}
      <APIProvider apiKey={apiKey} language="pt" region="MZ" libraries={markerLibraries}
        onLoad={() => setLoaded(true)} onError={(error) => { console.error("Google Maps indisponível; a usar Leaflet.", error); setFailed(true); }}>
        {loaded && <GoogleMapContent {...props} />}
      </APIProvider>
    </>
  );
}
