export type ProvisionedRole =
  | "developer"
  | "owner"
  | "manager"
  | "dispatcher"
  | "viewer";

export function isProvisionedAppProfile(profile: unknown): profile is {
  role: ProvisionedRole;
  display_name: string | null;
  disabled: boolean;
  organization_id?: string | null;
} {
  if (!profile || typeof profile !== "object") return false;
  const value = profile as Record<string, unknown>;
  if (
    value.display_name !== null &&
    value.display_name !== undefined &&
    typeof value.display_name !== "string"
  ) return false;
  if (
    value.organization_id !== undefined &&
    value.organization_id !== null &&
    typeof value.organization_id !== "string"
  ) return false;
  return (
    typeof value.role === "string" &&
    ["developer", "owner", "manager", "dispatcher", "viewer"].includes(value.role) &&
    typeof value.disabled === "boolean"
  );
}
