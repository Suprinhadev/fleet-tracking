export function isAllowedCorsOrigin(
  origin: string | undefined,
  allowedOrigins: string[],
) {
  if (!origin) return true;
  if (/^http:\/\/localhost:\d+$/.test(origin)) return true;
  return allowedOrigins.includes(origin);
}
