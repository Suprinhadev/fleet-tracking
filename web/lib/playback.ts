import { isValidCoordinates } from "./position-state";

export type PlaybackPoint = {
  latitude: number;
  longitude: number;
  fixTime: string;
  speed?: number;
  course: number;
};

export class InvalidPlaybackPayloadError extends Error {
  constructor() {
    super("Traccar returned an invalid route.");
    this.name = "InvalidPlaybackPayloadError";
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function normalizePlaybackPoints(value: unknown): PlaybackPoint[] {
  if (!Array.isArray(value)) {
    throw new InvalidPlaybackPayloadError();
  }

  return value
    .flatMap((item): PlaybackPoint[] => {
      if (!item || typeof item !== "object") return [];
      const raw = item as Record<string, unknown>;
      const latitude = finiteNumber(raw.latitude);
      const longitude = finiteNumber(raw.longitude);
      const fixTime = typeof raw.fixTime === "string"
        ? raw.fixTime
        : typeof raw.deviceTime === "string"
          ? raw.deviceTime
          : "";
      const timestamp = Date.parse(fixTime);
      if (
        latitude === null ||
        longitude === null ||
        !isValidCoordinates(latitude, longitude) ||
        !Number.isFinite(timestamp)
      ) {
        return [];
      }

      const speed = finiteNumber(raw.speed);
      const course = finiteNumber(raw.course);
      return [{
        latitude,
        longitude,
        fixTime,
        ...(speed !== null && speed >= 0 ? { speed } : {}),
        course: course ?? 0,
      }];
    })
    .sort((left, right) => Date.parse(left.fixTime) - Date.parse(right.fixTime));
}
