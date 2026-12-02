export type AccountStatus = "active" | "blocked" | "deleted";

export type AccountStatusProfile = {
  disabled: boolean;
  blocked_until?: string | null;
  deleted_at?: string | null;
};

export function getBlockedUntil(
  durationDays: number | null,
  now = Date.now(),
): string | null {
  if (durationDays === null) return null;
  if (
    !Number.isSafeInteger(durationDays) ||
    durationDays < 1 ||
    durationDays > 365
  ) {
    throw new RangeError("Block duration must be between 1 and 365 days");
  }
  return new Date(now + durationDays * 24 * 60 * 60 * 1000).toISOString();
}

export function getAccountStatus(
  profile: AccountStatusProfile,
  now = Date.now(),
): AccountStatus {
  if (profile.deleted_at) return "deleted";
  if (!profile.disabled) return "active";
  if (!profile.blocked_until) return "blocked";

  const blockedUntil = Date.parse(profile.blocked_until);
  return Number.isFinite(blockedUntil) && blockedUntil <= now
    ? "active"
    : "blocked";
}
