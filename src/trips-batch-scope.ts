import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppUser } from "./auth.js";

export function createTripsBatchScope(dependencies: {
  supabase: SupabaseClient;
  getOrganizationTree: (id: string) => Promise<string[]>;
  getOrganizationAncestors: (id: string) => Promise<string[]>;
}) {
  return async (user: AppUser, requestedIds: number[]): Promise<number[]> => {
    if (user.role === "developer") return requestedIds;
    const requested = user.role === "owner"
      ? requestedIds
      : requestedIds.filter((id) => user.deviceIds.includes(id));
    if (!requested.length || !user.organizationId) return [];

    let ownerId = user.id;
    let ownerOrganizationId = user.organizationId;
    if (user.role !== "owner") {
      const ancestors = await dependencies.getOrganizationAncestors(user.organizationId);
      if (!ancestors.includes(user.organizationId)) throw new Error("Invalid organization ancestry");
      const { data: owners, error } = await dependencies.supabase.from("app_profiles")
        .select("user_id, organization_id").eq("role", "owner")
        .in("organization_id", ancestors).limit(2);
      if (error) throw error;
      if (!owners || owners.length !== 1 || typeof owners[0].user_id !== "string" ||
          typeof owners[0].organization_id !== "string") {
        throw new Error("Ambiguous administrator organization");
      }
      ownerId = owners[0].user_id;
      ownerOrganizationId = owners[0].organization_id;
    }

    const organizations = await dependencies.getOrganizationTree(ownerOrganizationId);
    if (!organizations.includes(ownerOrganizationId) || !organizations.includes(user.organizationId)) {
      throw new Error("Invalid administrator organization tree");
    }
    const { data: owners, error: ownersError } = await dependencies.supabase.from("app_profiles")
      .select("user_id, organization_id").eq("role", "owner")
      .in("organization_id", organizations).limit(2);
    if (ownersError) throw ownersError;
    if (!owners || owners.length !== 1 || owners[0].user_id !== ownerId ||
        owners[0].organization_id !== ownerOrganizationId) {
      throw new Error("Overlapping administrator organizations");
    }

    const { data: vehicles, error: vehiclesError } = await dependencies.supabase
      .from("fleet_vehicles").select("traccar_device_id")
      .in("organization_id", organizations).in("traccar_device_id", requested)
      .is("deleted_at", null);
    if (vehiclesError) throw vehiclesError;
    const allowed = new Set((vehicles || []).map((vehicle) => Number(vehicle.traccar_device_id)));
    return requested.filter((id) => allowed.has(id));
  };
}
