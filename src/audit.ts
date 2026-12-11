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

export function buildOwnerAuditScope(
  actorId: string,
  organizationIds: string[],
): string {
  const filters = [`user_id.eq.${actorId}`];
  const uniqueOrganizationIds = [...new Set(
    organizationIds.filter((organizationId) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        organizationId,
      ),
    ),
  )];
  if (uniqueOrganizationIds.length) {
    filters.unshift(`organization_id.in.(${uniqueOrganizationIds.join(",")})`);
  }
  return filters.join(",");
}
