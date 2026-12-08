import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isWithinOrganizationLimit,
  type OrganizationPlanAccess,
  type OrganizationPlanChainRow,
} from "./organization-plans.js";

type QuotaDependencies = {
  supabase: SupabaseClient;
  getPlanChain: (organizationId: string) => Promise<{
    rows: OrganizationPlanChainRow[];
    access: OrganizationPlanAccess;
  }>;
  getOwnerOrganizationIds: (organizationId: string) => Promise<string[]>;
  getOrganizationTree: (organizationId: string) => Promise<string[]>;
};

export function createOrganizationQuotaChecker(dependencies: QuotaDependencies) {
  return async (
    organizationId: string,
    limitName: "organizations" | "users" | "vehicles",
    requestedCount = 1,
    excludedDeviceId?: number,
  ): Promise<string | null> => {
    const chain = await dependencies.getPlanChain(organizationId);
    if (!chain.access.planAssigned) {
      return chain.access.blockedReason === "suspended"
        ? "Organização suspensa. Contacte o suporte."
        : "Organização sem plano. Contacte o suporte.";
    }
    const { data: root, error: rootError } = await dependencies.supabase.rpc(
      "role_preset_owner", { p_organization: organizationId },
    );
    if (rootError) throw rootError;
    if (typeof root !== "string") {
      return "Organização sem âmbito de Admin válido. Contacte o suporte.";
    }
    const rootIndex = chain.rows.findIndex((row) => row.organization_id === root);
    const ownerIds = await dependencies.getOwnerOrganizationIds(root);
    if (rootIndex < 0 || !ownerIds.includes(organizationId)) {
      return "Hierarquia da organização inválida. Contacte o suporte.";
    }
    const ownerSet = new Set(ownerIds);
    for (const ancestor of chain.rows.slice(0, rootIndex + 1)) {
      if (!ownerSet.has(ancestor.organization_id)) {
        return "Hierarquia da organização inválida. Contacte o suporte.";
      }
      const subtree = (ancestor.organization_id === root
        ? ownerIds
        : await dependencies.getOrganizationTree(ancestor.organization_id))
        .filter((id) => ownerSet.has(id));
      if (!subtree.includes(ancestor.organization_id)) {
        return "Hierarquia da organização inválida. Contacte o suporte.";
      }
      let count = subtree.length - 1;
      if (limitName !== "organizations") {
        const table = limitName === "users" ? "app_profiles" : "fleet_vehicles";
        const column = limitName === "users" ? "user_id" : "traccar_device_id";
        let query = dependencies.supabase.from(table)
          .select(column, { count: "exact", head: true })
          .in("organization_id", subtree);
        if (limitName === "vehicles" && excludedDeviceId !== undefined) {
          query = query.neq("traccar_device_id", excludedDeviceId);
        }
        const result = await query;
        if (result.error) throw result.error;
        if (result.count === null) throw new Error("Could not verify organization quota");
        count = result.count;
      }
      const limit = ancestor.limits && typeof ancestor.limits === "object" &&
        !Array.isArray(ancestor.limits) ? Reflect.get(ancestor.limits, limitName) : undefined;
      if (!isWithinOrganizationLimit(count, requestedCount, limit)) {
        return `Limite de ${limitName} atingido pelo plano ${ancestor.plan_code || "da organização"}.`;
      }
    }
    return null;
  };
}
