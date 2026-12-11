const ORGANIZATION_QUOTA_ERROR_PREFIX = "organization_quota:";

export function getOrganizationQuotaErrorMessage(error: unknown): string | null {
  if (
    error === null ||
    typeof error !== "object" ||
    !("message" in error) ||
    typeof error.message !== "string" ||
    !error.message.startsWith(ORGANIZATION_QUOTA_ERROR_PREFIX)
  ) {
    return null;
  }

  return error.message.slice(ORGANIZATION_QUOTA_ERROR_PREFIX.length).trim();
}
