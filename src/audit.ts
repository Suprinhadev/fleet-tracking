const sensitiveAuditKeyPattern =
  /password|secret|token|imei|chassis|nuit|email|phone|sim|(?:photo|reset|redirect)?url/i;

export function redactAuditDetails(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditDetails(item));
  }
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      sensitiveAuditKeyPattern.test(key)
        ? "[redigido]"
        : redactAuditDetails(item),
    ]),
  );
}
