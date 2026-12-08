export type AccountStatus = "active" | "disabled" | "deleted";

export type AccountStatusProfile = {
  disabled: boolean;
  blocked_until?: string | null;
  deleted_at?: string | null;
};

export function getAccountStatus(profile: AccountStatusProfile, now = Date.now()): AccountStatus {
  if (profile.deleted_at) return "deleted";
  if (!profile.disabled) return "active";
  if (!profile.blocked_until) return "disabled";
  const until = Date.parse(profile.blocked_until);
  return Number.isFinite(until) && until <= now ? "active" : "disabled";
}

export function getAccountLifecycleFields(profile: AccountStatusProfile & {
  deleted_by?: string | null;
  deletion_reason?: string | null;
}) {
  const status = getAccountStatus(profile);
  return {
    status,
    disabled: status !== "active",
    blockedUntil: profile.blocked_until ?? null,
    deletedAt: profile.deleted_at ?? null,
    deletedBy: profile.deleted_by ?? null,
    deletionReason: profile.deletion_reason ?? null,
  };
}
