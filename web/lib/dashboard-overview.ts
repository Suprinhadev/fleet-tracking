import { getVehicleState } from "./position-state";

type OverviewDevice = {
  id: number;
  name?: string;
  plate?: string | null;
  status?: string | null;
  lastUpdate?: string | null;
  registrationStatus?: "active" | "inactive" | "suspended";
};

type OverviewPosition = {
  id: number;
  deviceId: number;
  fixTime: string;
  deviceTime?: string | null;
  speed: number;
  latitude?: number;
  longitude?: number;
  attributes?: Record<string, unknown>;
};

type OverviewAlert = {
  type: string;
  status: string;
  attributes?: Record<string, unknown>;
};

type OverviewStop = {
  startTime: string;
  endTime: string;
  duration?: number;
};

export type OverviewAlertCounts = {
  overspeed: number;
  ignition: number;
  batteryOrOffline: number;
  geofence: number;
};

export type OverviewAlertCategory = keyof OverviewAlertCounts;

export type OverviewAttentionVehicle = {
  id: number;
  name: string;
  plate: string | null;
  lastPositionAt: string | null;
  offlineDurationMs: number | null;
};

export function getOverviewAttentionVehicles(
  devices: OverviewDevice[],
  positions: OverviewPosition[],
  now = Date.now(),
): OverviewAttentionVehicle[] {
  const positionsById = new Map(positions.map((position) => [position.deviceId, position]));

  return devices
    .flatMap((device) => {
      const position = positionsById.get(device.id);
      if (getVehicleState(position, now, undefined, device) !== "offline") return [];

      const lastPositionAt = position?.fixTime || position?.deviceTime || null;
      const fixTime = lastPositionAt ? Date.parse(lastPositionAt) : Number.NaN;
      return [{
        id: device.id,
        name: device.name || "Veículo sem nome",
        plate: device.plate || null,
        lastPositionAt,
        offlineDurationMs: Number.isFinite(fixTime)
          ? Math.max(0, now - fixTime)
          : null,
      }];
    })
    .sort((left, right) => {
      if (left.offlineDurationMs === null) return right.offlineDurationMs === null ? 0 : -1;
      if (right.offlineDurationMs === null) return 1;
      return right.offlineDurationMs - left.offlineDurationMs;
    });
}

export function formatOfflineDuration(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

export function summarizeOverviewFleet(
  devices: OverviewDevice[],
  positions: OverviewPosition[],
  now = Date.now(),
) {
  const positionsById = new Map(positions.map((position) => [position.deviceId, position]));
  const devicesById = new Map(devices.map((device) => [device.id, device]));
  const deviceIds = new Set(
    devices.length ? devices.map((device) => device.id) : positions.map((position) => position.deviceId),
  );
  const counts = {
    moving: 0,
    parked: 0,
    idle: 0,
    unavailable: 0,
  };

  for (const deviceId of deviceIds) {
    const state = getVehicleState(positionsById.get(deviceId), now, undefined, devicesById.get(deviceId));
    if (state === "moving") counts.moving += 1;
    else if (state === "parked") counts.parked += 1;
    else if (state === "idle") counts.idle += 1;
    else counts.unavailable += 1;
  }

  return {
    total: deviceIds.size,
    activeAssigned: devices.filter((device) =>
      device.registrationStatus !== "inactive" &&
      device.registrationStatus !== "suspended",
    ).length,
    ...counts,
  };
}

function normalizeAlertType(value: unknown): string {
  return typeof value === "string"
    ? value.toLowerCase().replace(/[^a-z0-9]/g, "")
    : "";
}

export function getOverviewAlertCategory(
  alert: Pick<OverviewAlert, "type" | "attributes">,
): OverviewAlertCategory | null {
  const type = normalizeAlertType(alert.type);
  const alarm = normalizeAlertType(alert.attributes?.alarm);
  if (type.includes("overspeed")) return "overspeed";
  if (type.includes("ignition")) return "ignition";
  if (
    type.includes("deviceoffline") ||
    type.includes("battery") ||
    alarm.includes("battery")
  ) {
    return "batteryOrOffline";
  }
  if (type.includes("geofence")) return "geofence";
  return null;
}

export function countOpenOverviewAlerts(alerts: OverviewAlert[]): OverviewAlertCounts {
  const counts: OverviewAlertCounts = {
    overspeed: 0,
    ignition: 0,
    batteryOrOffline: 0,
    geofence: 0,
  };

  for (const alert of alerts) {
    if (alert.status !== "open") continue;
    const category = getOverviewAlertCategory(alert);
    if (category) counts[category] += 1;
  }

  return counts;
}

export function sumOverviewStopDurationMs(stops: OverviewStop[]): number {
  return stops.reduce((total, stop) => {
    const duration = typeof stop.duration === "number" && Number.isFinite(stop.duration)
      ? stop.duration
      : Date.parse(stop.endTime) - Date.parse(stop.startTime);
    return Number.isFinite(duration) && duration > 0 ? total + duration : total;
  }, 0);
}
