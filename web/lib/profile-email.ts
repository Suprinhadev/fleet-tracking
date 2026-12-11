export function getChangedProfileEmail(
  currentEmail: string | null | undefined,
  requestedEmail: string,
): string | undefined {
  const requested = requestedEmail.trim();
  if (!requested) return undefined;
  if (requested.toLowerCase() === (currentEmail || "").trim().toLowerCase()) {
    return undefined;
  }
  return requested;
}
