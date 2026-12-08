import type { SupabaseClient } from "@supabase/supabase-js";
import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppUser } from "./auth.js";
import { buildAuditVisibilityFilter } from "./audit-routes.js";
import { hasPermission } from "./permissions.js";
import { getAccountStatus } from "./account-status.js";

type OverviewDependencies = {
  supabase: SupabaseClient;
  getOwnerOrganizationIds: (organizationId: string) => Promise<string[]>;
  getOrganizationDeviceIds: (organizationIds: string[], deviceIds: number[]) => Promise<number[]>;
  getDevices: () => Promise<Array<{ id: number; name: string }>>;
};

export function createUserOverviewHandler(dependencies: OverviewDependencies): RequestHandler {
  return async (req, res) => {
    const appUser = res.locals.appUser as AppUser | undefined;
    if (!appUser || !["developer", "owner"].includes(appUser.role) ||
        !hasPermission(appUser, "users.manage")) {
      return res.status(403).json({ error: "Permissão insuficiente" });
    }

    const userId = z.string().uuid().safeParse(req.params.userId);
    if (!userId.success) {
      return res.status(400).json({ error: "Utilizador inválido" });
    }

    try {
      const { data: profile, error: profileError } = await dependencies.supabase
        .from("app_profiles")
        .select("role, display_name, disabled, blocked_until, deleted_at, organization_id")
        .eq("user_id", userId.data)
        .maybeSingle();
      if (profileError) throw profileError;
      const ownerOrganizationIds = appUser.role === "owner" && appUser.organizationId
        ? await dependencies.getOwnerOrganizationIds(appUser.organizationId)
        : [];
      if (appUser.role === "owner" &&
          (!profile || !profile.organization_id ||
           !ownerOrganizationIds.includes(profile.organization_id) ||
           profile.role === "developer")) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }

      const { data: authData, error: authError } =
        await dependencies.supabase.auth.admin.getUserById(userId.data);
      if (authError && authError.status !== 404) throw authError;
      if (authError || !authData.user) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }

      const canViewVehicles = hasPermission(appUser, "vehicles.view");
      const canViewAudit = hasPermission(appUser, "audit.view");
      const organizationIds = ownerOrganizationIds;

      let organizationName: string | null = null;
      if (profile?.organization_id) {
        const { data, error } = await dependencies.supabase
          .from("organizations")
          .select("name")
          .eq("id", profile.organization_id)
          .maybeSingle();
        if (error) throw error;
        organizationName = data?.name ?? null;
      }

      let vehicles: Array<{ id: number; name: string }> = [];
      if (canViewVehicles) {
        const assignedIds = new Set<number>();
        const pageSize = 1000;
        for (let offset = 0; ; offset += pageSize) {
          const { data, error } = await dependencies.supabase
            .from("user_devices")
            .select("traccar_device_id")
            .eq("user_id", userId.data)
            .order("traccar_device_id", { ascending: true })
            .range(offset, offset + pageSize - 1);
          if (error) throw error;
          const rows = data || [];
          for (const row of rows) {
            const id = Number(row.traccar_device_id);
            if (Number.isSafeInteger(id) && id > 0) assignedIds.add(id);
          }
          if (rows.length < pageSize) break;
        }
        let deviceIds = [...assignedIds];
        if (appUser.role === "owner") {
          const scopedIds: number[] = [];
          for (let offset = 0; offset < deviceIds.length; offset += 500) {
            scopedIds.push(...await dependencies.getOrganizationDeviceIds(
              organizationIds,
              deviceIds.slice(offset, offset + 500),
            ));
          }
          deviceIds = scopedIds;
        }
        if (deviceIds.length) {
          const allowedIds = new Set(deviceIds);
          vehicles = (await dependencies.getDevices())
            .filter((device) => allowedIds.has(device.id))
            .map((device) => ({ id: device.id, name: device.name }));
        }
      }

      let recentAudit: Array<{
        id: number;
        action: string;
        entity_type: string;
        entity_id: string | null;
        user_id: string | null;
        created_at: string;
      }> = [];
      if (canViewAudit) {
        const targetFilter = `user_id.eq.${userId.data},and(entity_type.eq.user,entity_id.eq.${userId.data})`;
        const visibilityFilter = appUser.role === "owner"
          ? buildAuditVisibilityFilter({
              kind: "organization",
              actorId: appUser.id,
              organizationIds,
            })
          : null;
        const filter = visibilityFilter
          ? `and(or(${targetFilter}),or(${visibilityFilter}))`
          : targetFilter;
        const { data, error } = await dependencies.supabase
          .from("action_audit")
          .select("id, action, entity_type, entity_id, user_id, created_at")
          .or(filter)
          .order("created_at", { ascending: false })
          .limit(20);
        if (error) throw error;
        recentAudit = (data || []).map((entry) => ({
          id: entry.id,
          action: entry.action,
          entity_type: entry.entity_type,
          entity_id: entry.entity_id,
          user_id: entry.user_id,
          created_at: entry.created_at,
        }));
      }

      const metadata = authData.user.user_metadata;
      return res.json({
        id: authData.user.id,
        displayName: profile?.display_name || null,
        email: authData.user.email || null,
        contact: typeof metadata?.contact === "string" ? metadata.contact : null,
        whatsapp: typeof metadata?.whatsapp === "string" ? metadata.whatsapp : null,
        role: profile?.role || "viewer",
        organizationId: profile?.organization_id || null,
        organizationName,
        disabled: profile ? getAccountStatus(profile) !== "active" : false,
        vehicles,
        vehiclesRestricted: !canViewVehicles,
        recentAudit,
      });
    } catch {
      console.error("Could not load user overview");
      return res.status(500).json({ error: "Não foi possível carregar o utilizador" });
    }
  };
}
