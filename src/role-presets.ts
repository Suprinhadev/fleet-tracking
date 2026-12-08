import type { RequestHandler } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppUser } from "./auth.js";
import { getEffectivePermissions, ROLE_BASE_PERMISSIONS } from "./permissions.js";
import type { OrganizationPlanAccess } from "./organization-plans.js";

export const editableRoles = ["manager", "dispatcher", "viewer"] as const;
export type EditableRole = typeof editableRoles[number];

export function isEditableRole(role: string): role is EditableRole {
  return editableRoles.some((value) => value === role);
}

const assignablePermissions = new Set(ROLE_BASE_PERMISSIONS.owner);
const presetSchema = z.object({
  organizationId: z.string().uuid().optional(),
  permissions: z.array(z.string().min(1)).max(assignablePermissions.size),
}).strict().refine((value) => new Set(value.permissions).size === value.permissions.length);
const querySchema = z.object({ organizationId: z.string().uuid().optional() }).strict();
const responseSchema = z.object({
  organizationId: z.string().uuid().nullable(),
  source: z.enum(["base", "default", "organization"]),
  permissions: z.array(z.string()).nullable(),
});
const updateResultSchema = z.object({
  affectedUsersCount: z.number().int().nonnegative(),
  affectedUserIds: z.array(z.string().uuid()),
  permissionsRemoved: z.boolean(),
});

export async function resolveRolePreset(
  supabase: SupabaseClient,
  organizationId: string | null,
  role: EditableRole,
) {
  const { data, error } = await supabase.rpc("get_role_permission_preset", {
    p_organization: organizationId,
    p_role: role,
  });
  if (error) throw error;
  const result = responseSchema.parse(data);
  return {
    organizationId: result.organizationId,
    source: result.source,
    permissions: result.permissions ?? [...ROLE_BASE_PERMISSIONS[role]],
  };
}

export function createRolePresetHandlers(dependencies: {
  supabase: SupabaseClient;
  getPlanAccess: (organizationId: string) => Promise<OrganizationPlanAccess>;
  invalidateLive: (userId: string, accessRevoked: boolean) => void;
}) {
  async function getScope(user: AppUser, requestedId?: string): Promise<string | null> {
    if (user.role === "owner" && (!user.organizationId ||
        (requestedId && requestedId !== user.organizationId))) {
      throw new Error("forbidden");
    }
    const organizationId = user.role === "owner" ? user.organizationId : requestedId || null;
    if (!organizationId) return null;
    const { data, error } = await dependencies.supabase.rpc("role_preset_owner", {
      p_organization: organizationId,
    });
    if (error) throw error;
    if (typeof data !== "string" || (user.role === "owner" && data !== user.organizationId)) {
      throw new Error("invalid_scope");
    }
    return data;
  }

  const list: RequestHandler = async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: "Organização inválida" });
    const user = res.locals.appUser as AppUser;
    try {
      const organizationId = await getScope(user, parsed.data.organizationId);
      const presets = await Promise.all(editableRoles.map(async (role) => ({
        role,
        ...await resolveRolePreset(dependencies.supabase, organizationId, role),
      })));
      return res.json({ organizationId, presets });
    } catch (error) {
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).json({ error: "Organização fora do âmbito" });
      }
      console.error("Could not load role presets:", error);
      return res.status(503).json({ error: "Não foi possível verificar os presets" });
    }
  };

  const update: RequestHandler = async (req, res) => {
    const role = req.params.role;
    const parsed = presetSchema.safeParse(req.body);
    if (typeof role !== "string" || !isEditableRole(role) || !parsed.success) {
      return res.status(400).json({ error: "Preset inválido" });
    }
    const user = res.locals.appUser as AppUser;
    const permissions = parsed.data.permissions;
    if (permissions.some((permission) => !assignablePermissions.has(permission)) ||
        (user.role === "owner" && permissions.some((permission) =>
          !user.effectivePermissions.includes(permission)))) {
      return res.status(403).json({ error: "Permissões não atribuíveis" });
    }
    try {
      const organizationId = await getScope(user, parsed.data.organizationId);
      if (organizationId) {
        const plan = await dependencies.getPlanAccess(organizationId);
        const allowed = new Set(getEffectivePermissions(
          role, plan.modules, plan.limits, permissions, true, plan.planAssigned,
        ));
        if (!plan.planAssigned || permissions.some((permission) => !allowed.has(permission))) {
          return res.status(403).json({ error: "Permissões excedem o plano da organização" });
        }
      }
      const { data, error } = await dependencies.supabase.rpc("update_role_permission_preset", {
        p_actor: user.id,
        p_organization: organizationId,
        p_role: role,
        p_permissions: permissions,
        p_base_permissions: ROLE_BASE_PERMISSIONS[role],
      });
      if (error) throw error;
      const result = updateResultSchema.parse(data);
      if (result.permissionsRemoved) {
        for (const id of result.affectedUserIds) dependencies.invalidateLive(id, true);
      }
      return res.json({
        organizationId,
        role,
        permissions,
        affectedUsersCount: result.affectedUsersCount,
        permissionsRemoved: result.permissionsRemoved,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).json({ error: "Organização fora do âmbito" });
      }
      console.error("Could not update role preset:", error);
      return res.status(503).json({ error: "Não foi possível atualizar o preset; verifique a auditoria antes de repetir" });
    }
  };
  return { list, update };
}
