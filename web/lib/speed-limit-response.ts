export function hasConfirmedSpeedLimit(
  response: unknown,
  expectedLimit: number | null,
): boolean {
  if (
    typeof response !== "object" ||
    response === null ||
    Array.isArray(response) ||
    !Object.prototype.hasOwnProperty.call(response, "speedLimitKmh")
  ) {
    return false;
  }

  return (response as Record<string, unknown>).speedLimitKmh === expectedLimit;
}
