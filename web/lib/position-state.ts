export type LivePosition = {
  id: number;
  deviceId: number;
  fixTime: string;
  deviceTime?: string | null;
  speed: number;
  attributes?: Record<string, unknown>;
};

export type LivePositionStatus =
  | "no-data"
  | "stale"
  | "unknown"
  | "moving"
  | "stationary";

export type VehicleState =
  | "moving"
  | "parked"
  | "idle"
  | "offline"
  | "stale"
  | "unknown"
  | "gps-invalid";

export const MAX_POSITION_AGE_MS = 10 * 60 * 1000;
export const MAX_STATIONARY_SPEED_KNOTS = 0.5;
export const MAX_COMMUNICATION_AGE_MS = 30 * 60 * 1000;

export type DeviceConnection = {
  status?: string | null;
  lastUpdate?: string | null;
};

function positionTime(position: LivePosition): number {
  const fixTime = Date.parse(position.fixTime || "");
  return Number.isFinite(fixTime) ? fixTime : Date.parse(position.deviceTime || "");
}

export function isValidCoordinates(latitude: unknown, longitude: unknown): boolean {
  return (
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180
  );
}

export function getLivePositionStatus(
  position: LivePosition | null | undefined,
  now = Date.now(),
): LivePositionStatus {
  if (!position) return "no-data";

  const fixTime = Date.parse(position.fixTime);
  const age = now - fixTime;
  if (!Number.isFinite(fixTime) || age < 0 || age > MAX_POSITION_AGE_MS) {
    return "stale";
  }
  if (
    typeof position.speed !== "number" ||
    !Number.isFinite(position.speed) ||
    position.speed < 0
  ) {
    return "unknown";
  }
  if (
    position.speed > MAX_STATIONARY_SPEED_KNOTS ||
    position.attributes?.motion === true ||
    position.attributes?.motion === "true"
  ) {
    return "moving";
  }
  return "stationary";
}

export function getVehicleState(
  position: (LivePosition & {
    latitude?: number;
    longitude?: number;
  }) | null | undefined,
  now = Date.now(),
  offlineAfterMs = MAX_COMMUNICATION_AGE_MS,
  device?: DeviceConnection,
): VehicleState {
  if (!position) return "offline";

  if (
    position.latitude !== undefined ||
    position.longitude !== undefined
  ) {
    if (!isValidCoordinates(position.latitude, position.longitude)) {
      return "gps-invalid";
    }
  }

  const fixTime = positionTime(position);
  if (!Number.isFinite(fixTime) || now - fixTime < 0) return "stale";

  const age = now - fixTime;
  const times = [
    fixTime,
    Date.parse(position.deviceTime || ""),
    device?.status?.toLowerCase() === "online"
      ? Date.parse(device.lastUpdate || "")
      : NaN,
  ].filter((time) => Number.isFinite(time) && time <= now);
  if (now - Math.max(...times) > offlineAfterMs) return "offline";
  if (typeof position.speed !== "number" ||
      !Number.isFinite(position.speed) || position.speed < 0) return "unknown";
  if (
    position.speed > MAX_STATIONARY_SPEED_KNOTS ||
    position.attributes?.motion === true ||
    position.attributes?.motion === "true"
  ) return age > MAX_POSITION_AGE_MS ? "stale" : "moving";

  const ignition = position.attributes?.ignition;
  if (ignition === true || ignition === "true") return "idle";
  if (ignition === false || ignition === "false" || ignition == null) return "parked";
  return "unknown";
}

export function mergeLatestPositions<T extends LivePosition>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const latestByDevice = new Map<number, T>();

  for (const position of [...current, ...incoming]) {
    if (!Number.isSafeInteger(position.deviceId) || position.deviceId <= 0) {
      continue;
    }

    const fixTime = positionTime(position);
    if (!Number.isFinite(fixTime)) continue;

    const previous = latestByDevice.get(position.deviceId);
    if (!previous) {
      latestByDevice.set(position.deviceId, position);
      continue;
    }

    const previousFixTime = positionTime(previous);
    if (
      fixTime > previousFixTime ||
      (fixTime === previousFixTime && position.id >= previous.id)
    ) {
      latestByDevice.set(position.deviceId, position);
    }
  }

  return Array.from(latestByDevice.values()).sort(
    (a, b) => positionTime(b) - positionTime(a),
  );
}
