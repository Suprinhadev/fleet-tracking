import type { SupabaseClient } from "@supabase/supabase-js";
import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppRole, AppUser } from "./auth.js";
import { getAccountStatus, type AccountStatusProfile } from "./account-status.js";
import { hasPermission } from "./permissions.js";

type LifecycleAction = "block" | "unblock" | "delete" | "restore";
type TargetProfile = AccountStatusProfile & {
  role: string;
  organization_id: string | null;
};
type LifecycleResult = {
  status: number;
  body: Record<string, unknown>;
};
type Dependencies = {
  supabase: SupabaseClient;
  invalidateLive: (userId: string, revoked: boolean) => void;
  getUserOrganizationIds?: (user: AppUser) => Promise<string[]>;
};

const blockSchema = z.object({
  blockedUntil: z.iso.datetime({ offset: true }).nullable().optional(),
  durationDays: z.number().int().min(1).max(365).nullable().optional(),
}).strict().refine(
  (value) => (value.blockedUntil !== undefined) !== (value.durationDays !== undefined),
);
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
const emptySchema = z.object({}).strict();
const rank: Record<AppRole, number> = {
  developer: 4, owner: 3, manager: 2, dispatcher: 1, viewer: 0,
};

export function canManageLifecycleTarget(
  actor: AppUser,
  target: { role: string; organization_id: string | null },
  organizationIds = actor.organizationId ? [actor.organizationId] : [],
) {
  if (actor.role === "developer") return true;
  if (!hasPermission(actor, "users.manage") || !actor.organizationId ||
      !target.organization_id || !organizationIds.includes(target.organization_id) ||
      target.role === "developer") return false;
  return Object.hasOwn(rank, target.role) && rank[actor.role] > rank[target.role as AppRole];
}

async function getPendingDeletionTargetIds(supabase: SupabaseClient, userIds: string[]) {
  const ids = [...new Set(userIds)];
  const pendingIds = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = ids.slice(offset, offset + 200);
    const { data, error, count } = await supabase.from("user_deletion_requests")
      .select("target_user_id", { count: "exact" }).eq("status", "pending").in("target_user_id", batch);
    if (error) throw error;
    if (!data || count === null || count !== data.length) {
      throw new Error("Could not verify all pending deletion requests");
    }
    const allowed = new Set(batch);
    for (const row of data) {
      if (typeof row.target_user_id !== "string" || !allowed.has(row.target_user_id)) {
        throw new Error("Invalid pending deletion request target");
      }
      pendingIds.add(row.target_user_id);
    }
  }
  return pendingIds;
}

export async function addPendingDeletionFlags<T extends { id: string }>(
  supabase: SupabaseClient,
  users: T[],
): Promise<Array<T & { deletionRequestPending: boolean }>> {
  const pendingIds = await getPendingDeletionTargetIds(supabase, users.map((user) => user.id));
  return users.map((user) => ({ ...user, deletionRequestPending: pendingIds.has(user.id) }));
}

export function createAccountLifecycleHandlers(dependencies: Dependencies) {
  const pending = new Set<string>();
  async function synchronize(userId: string, blocking: boolean, until: string | null, revokedAt: string) {
    dependencies.invalidateLive(userId, true);
    let sessionsFailed = false;
    try {
      const { error } = await dependencies.supabase.from("app_sessions")
        .update({ revoked_at: revokedAt }).eq("user_id", userId).is("revoked_at", null);
      if (error) throw error;
    } catch (error) {
      console.error("Could not revoke observed sessions:", error);
      sessionsFailed = true;
    }

    let authFailure = false;
    const remaining = blocking && until ? Date.parse(until) - Date.now() : null;
    if (remaining !== null && remaining <= 0) {
      authFailure = true;
    } else {
      const duration = !blocking ? "none" : remaining === null
        ? "876000h" : `${(remaining / 3_600_000).toFixed(9)}h`;
      try {
        const { error } = await dependencies.supabase.auth.admin.updateUserById(
          userId, { ban_duration: duration },
        );
        if (error) throw error;
      } catch (error) {
        console.error("Could not synchronize Supabase Auth ban:", error);
        authFailure = true;
      }
    }
    if (sessionsFailed || authFailure) {
      return { status: 502, body: {
        error: "O perfil foi atualizado, mas falhou a sincronização com sessões ou Supabase Auth; é necessária reconciliação.",
        partial: true, authBanFailed: authFailure, sessionRevocationFailed: sessionsFailed,
      } };
    }
    return null;
  }

  async function change(
    actor: AppUser,
    userId: string,
    action: LifecycleAction,
    input: { blockedUntil?: string | null; reason?: string } = {},
  ): Promise<LifecycleResult> {
    if (actor.id === userId || (actor.role !== "developer" && !hasPermission(actor, "users.manage")) ||
        (action === "restore" && actor.role !== "developer")) {
      return { status: 403, body: { error: "Acesso negado a esta conta" } };
    }
    if (pending.has(userId)) {
      return { status: 409, body: { error: "Já existe uma alteração de conta em curso" } };
    }
    pending.add(userId);

    try {
      const { data, error } = await dependencies.supabase.from("app_profiles")
        .select("role, organization_id, disabled, blocked_until, deleted_at")
        .eq("user_id", userId).maybeSingle();
      if (error) throw error;
      const target = data as TargetProfile | null;
      if (!target) return { status: 404, body: { error: "Utilizador não encontrado" } };
      const organizationIds = actor.role === "developer"
        ? []
        : dependencies.getUserOrganizationIds
          ? await dependencies.getUserOrganizationIds(actor)
          : actor.organizationId ? [actor.organizationId] : [];
      if (!canManageLifecycleTarget(actor, target, organizationIds)) {
        return { status: 403, body: { error: "Acesso negado a esta conta" } };
      }

      const status = getAccountStatus(target);
      if (action !== "restore" && action !== "delete" && status === "deleted") {
        return { status: 409, body: { error: "Restaure a conta eliminada pelo fluxo próprio" } };
      }
      if (action === "restore" && status !== "deleted") {
        return { status: 409, body: { error: "A conta não está eliminada" } };
      }
      if (action === "delete" && actor.role !== "developer") {
        if (status === "deleted") return { status: 409, body: { error: "A conta já está eliminada" } };
        const { data: requestId, error: requestError } = await dependencies.supabase.rpc(
          "create_user_deletion_request",
          { p_actor: actor.id, p_target: userId, p_reason: input.reason,
            p_expected_role: target.role, p_expected_organization: target.organization_id },
        );
        if (requestError?.code === "23505") {
          return { status: 409, body: { error: "Já existe um pedido pendente para este utilizador" } };
        }
        if (requestError) {
          console.error("Could not confirm deletion request transaction:", requestError);
          return { status: 502, body: {
            error: "Não foi possível confirmar o pedido; verifique os pedidos e a auditoria antes de repetir.",
            partial: true,
          } };
        }
        if (!requestId) return { status: 409, body: { error: "O estado ou âmbito da conta mudou" } };
        if (!z.string().uuid().safeParse(requestId).success) {
          console.error("Unexpected deletion request transaction response");
          return { status: 502, body: { error: "Confirme o pedido e a auditoria antes de repetir.", partial: true } };
        }
        return { status: 202, body: { requestId, status: "pending" } };
      }

      const revokedAt = new Date().toISOString();
      const blocking = action === "block" || action === "delete";
      const until = action === "block" ? input.blockedUntil ?? null : null;
      if (until && (!Number.isFinite(Date.parse(until)) || Date.parse(until) <= Date.now())) {
        return { status: 400, body: { error: "A data de fim deve estar no futuro" } };
      }
      const updates = action === "block"
        ? { disabled: true, blocked_until: until }
        : action === "delete"
          ? {
              disabled: true, blocked_until: null, deleted_at: revokedAt,
              deleted_by: actor.id, deletion_reason: input.reason,
            }
          : action === "restore"
            ? {
                disabled: false, blocked_until: null, deleted_at: null,
                deleted_by: null, deletion_reason: null,
              }
            : { disabled: false, blocked_until: null };

      const { data: applied, error: applyError } = await dependencies.supabase.rpc(
        "apply_account_lifecycle",
        { p_actor: actor.id, p_target: userId, p_action: action, p_until: until,
          p_reason: input.reason ?? null, p_at: revokedAt,
          p_expected_role: target.role, p_expected_organization: target.organization_id },
      );
      if (applyError) {
        console.error("Could not confirm account lifecycle transaction:", applyError);
        dependencies.invalidateLive(userId, true);
        return { status: 502, body: {
          error: "Não foi possível confirmar a alteração; verifique o perfil e a auditoria antes de repetir.",
          partial: true,
        } };
      }
      if (!applied) return { status: 409, body: { error: "O estado ou âmbito da conta mudou" } };
      const syncError = await synchronize(userId, blocking, until, revokedAt);
      if (syncError) return syncError;
      return { status: 200, body: { id: userId, status: getAccountStatus(updates), blockedUntil: until } };
    } catch (error) {
      console.error("Account lifecycle operation failed:", error);
      return { status: 500, body: { error: "Não foi possível alterar o ciclo de vida da conta" } };
    } finally {
      pending.delete(userId);
    }
  }

  function handler(action: LifecycleAction): RequestHandler {
    return async (req, res) => {
      const userId = z.string().uuid().safeParse(req.params.userId);
      const body = (action === "block" ? blockSchema : action === "delete" || action === "restore" ? reasonSchema : emptySchema)
        .safeParse(req.body ?? {});
      if (!userId.success || !body.success) {
        return res.status(400).json({ error: "Dados de utilizador inválidos" });
      }
      let input: { blockedUntil?: string | null; reason?: string } = {};
      if (action === "block") {
        const value = blockSchema.parse(body.data);
        if (value.blockedUntil !== undefined) {
          input = { blockedUntil: value.blockedUntil };
        } else if (value.durationDays === null) {
          input = { blockedUntil: null };
        } else if (value.durationDays !== undefined) {
          input = { blockedUntil: new Date(Date.now() + value.durationDays * 86_400_000).toISOString() };
        } else {
          return res.status(400).json({ error: "Indique a duração do bloqueio" });
        }
      } else if (action === "delete" || action === "restore") {
        input = { reason: reasonSchema.parse(body.data).reason };
      }
      const result = await change(res.locals.appUser as AppUser, userId.data, action, input);
      return res.status(result.status).json(result.body);
    };
  }
  const listRequests: RequestHandler = async (_req, res) => {
    if ((res.locals.appUser as AppUser).role !== "developer") {
      return res.status(403).json({ error: "Apenas Developer pode consultar pedidos" });
    }
    const requests: Record<string, unknown>[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await dependencies.supabase.from("user_deletion_requests")
        .select("id, requested_by, target_user_id, reason, status, reviewed_by, reviewed_at, created_at")
        .eq("status", "pending").order("created_at", { ascending: true })
        .order("id", { ascending: true }).range(offset, offset + 999);
      if (error || !data) {
        console.error("Could not list deletion requests:", error);
        return res.status(500).json({ error: "Não foi possível consultar os pedidos" });
      }
      requests.push(...data);
      if (data.length < 1000) break;
    }
    return res.json(requests);
  };
  function review(approve: boolean): RequestHandler {
    return async (req, res) => {
      const actor = res.locals.appUser as AppUser;
      if (actor.role !== "developer") return res.status(403).json({ error: "Apenas Developer pode rever pedidos" });
      const requestId = z.string().uuid().safeParse(req.params.requestId);
      if (!requestId.success) return res.status(400).json({ error: "Pedido inválido" });
      const { data: request, error: lookupError } = await dependencies.supabase.from("user_deletion_requests")
        .select("target_user_id, status").eq("id", requestId.data).maybeSingle();
      if (lookupError) {
        console.error("Could not load deletion request:", lookupError);
        return res.status(500).json({ error: "Não foi possível consultar o pedido" });
      }
      const target = z.string().uuid().safeParse(request?.target_user_id);
      if (!target.success || request?.status !== "pending") {
        return res.status(409).json({ error: "Pedido indisponível ou conta alterada" });
      }
      if (pending.has(target.data)) return res.status(409).json({ error: "Já existe uma alteração de conta em curso" });
      pending.add(target.data);
      try {
        const at = new Date().toISOString();
        const { data, error } = await dependencies.supabase.rpc("review_user_deletion_request", {
          p_request: requestId.data, p_actor: actor.id, p_approve: approve, p_at: at,
        });
        if (error) {
          console.error("Could not confirm deletion review transaction:", error);
          if (approve) dependencies.invalidateLive(target.data, true);
          return res.status(502).json({
            error: "Não foi possível confirmar a decisão; verifique o pedido, o perfil e a auditoria antes de repetir.",
            partial: true,
          });
        }
        const parsed = z.object({ targetUserId: z.string().uuid(), reason: z.string() }).safeParse(data);
        if (data === null) {
          return res.status(409).json({ error: "Pedido indisponível ou conta alterada" });
        }
        if (!parsed.success || parsed.data.targetUserId !== target.data) {
          if (approve) dependencies.invalidateLive(target.data, true);
          console.error("Unexpected deletion review transaction response");
          return res.status(502).json({ error: "Confirme o pedido, o perfil e a auditoria antes de repetir.", partial: true });
        }
        if (approve) {
          const syncError = await synchronize(target.data, true, null, at);
          if (syncError) return res.status(syncError.status).json({ ...syncError.body, requestId: requestId.data });
        }
        return res.json({ requestId: requestId.data, status: approve ? "approved" : "rejected" });
      } finally {
        pending.delete(target.data);
      }
    };
  }
  return {
    change,
    block: handler("block"),
    unblock: handler("unblock"),
    delete: handler("delete"),
    restore: handler("restore"),
    listRequests,
    approveRequest: review(true),
    rejectRequest: review(false),
  };
}
