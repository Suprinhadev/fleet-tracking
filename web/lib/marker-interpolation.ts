export type MarkerPosition = { latitude: number; longitude: number; course: number };

export function interpolateMarker(
  from: MarkerPosition,
  to: MarkerPosition,
  progress: number,
): MarkerPosition {
  const fraction = Math.min(1, Math.max(0, progress));
  const angle = ((to.course - from.course + 540) % 360 + 360) % 360 - 180;
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * fraction,
    longitude: from.longitude + (to.longitude - from.longitude) * fraction,
    course: ((from.course + angle * fraction) % 360 + 360) % 360,
  };
}
