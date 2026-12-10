const KNOTS_TO_KILOMETERS_PER_HOUR = 1.852;

export function knotsToKilometersPerHour(speedKnots: number) {
  return speedKnots * KNOTS_TO_KILOMETERS_PER_HOUR;
}

export function formatDuration(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}
