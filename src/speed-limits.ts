import { z } from "zod";

export const SPEED_LIMIT_KMH_MIN = 1;
export const SPEED_LIMIT_KMH_MAX = 300;
const KILOMETERS_PER_KNOT = 1.852;

export const speedLimitKmhSchema = z.number()
  .int()
  .min(SPEED_LIMIT_KMH_MIN)
  .max(SPEED_LIMIT_KMH_MAX)
  .nullable();

export const speedLimitKmhUpdateSchema = z.object({
  speedLimitKmh: speedLimitKmhSchema.optional(),
});

export type TraccarDeviceWithAttributes = {
  attributes?: Record<string, unknown> | null;
};

export function speedLimitKmhToKnots(speedLimitKmh: number): number {
  if (
    !Number.isInteger(speedLimitKmh) ||
    speedLimitKmh < SPEED_LIMIT_KMH_MIN ||
    speedLimitKmh > SPEED_LIMIT_KMH_MAX
  ) {
    throw new RangeError(
      `Speed limit must be between ${SPEED_LIMIT_KMH_MIN} and ${SPEED_LIMIT_KMH_MAX} km/h`,
    );
  }
  return speedLimitKmh / KILOMETERS_PER_KNOT;
}

export function withTraccarSpeedLimit<T extends TraccarDeviceWithAttributes>(
  device: T,
  speedLimitKmh: number | null,
): T {
  const attributes = { ...(device.attributes || {}) };
  if (speedLimitKmh === null) {
    delete attributes.speedLimit;
  } else {
    attributes.speedLimit = speedLimitKmhToKnots(speedLimitKmh);
  }
  return { ...device, attributes };
}

export function toVehicleSpeedLimitMetadata(speedLimitKmh: number | null) {
  return { speed_limit_kmh: speedLimitKmh };
}

export function toVehicleSpeedLimitApiResponse(
  metadata: { speed_limit_kmh?: number | null } | null | undefined,
) {
  return { speedLimitKmh: metadata?.speed_limit_kmh ?? null };
}
