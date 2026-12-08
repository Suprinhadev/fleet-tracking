import type { SupabaseClient } from "@supabase/supabase-js";

type OwnerInput = {
  actorId: string;
  email: string;
  password: string;
  displayName: string;
} & (
  | { planId: string; organizationId?: never; deviceIds?: never }
  | { organizationId: string; deviceIds: number[]; planId?: never }
);

export async function provisionOwner(supabase: SupabaseClient, input: OwnerInput) {
  if (input.organizationId) {
    const { data, error } = await supabase.rpc("can_provision_existing_owner", {
      p_organization: input.organizationId, p_devices: input.deviceIds,
    });
    if (error) throw error;
    if (data !== true) return { status: 409, body: {
      error: "A organização deve ser raiz, ter plano ativo e não ter outro Admin; os veículos devem pertencer ao seu âmbito.",
    } };
  } else {
    const { data: plan, error: planError } = await supabase.from("plans")
      .select("id").eq("id", input.planId).eq("status", "active").maybeSingle();
    if (planError) throw planError;
    if (!plan) return { status: 400, body: { error: "Plano ativo não encontrado" } };
  }

  const { data, error: authError } = await supabase.auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
    user_metadata: { displayName: input.displayName, role: "owner" },
  });
  if (authError || !data.user) {
    if (!authError || !authError.status || authError.status >= 500) {
      return { status: 502, body: {
        error: "Estado da criação no Auth desconhecido; reconcilie a conta antes de repetir.",
        partial: true,
      } };
    }
    return { status: 400, body: { error: authError?.message || "Falha na criação da conta" } };
  }
  const user = data.user;
  let result;
  try {
    result = input.organizationId
      ? await supabase.rpc("provision_existing_owner", {
        p_actor: input.actorId, p_user: user.id, p_name: input.displayName,
        p_organization: input.organizationId, p_devices: input.deviceIds,
      })
      : await supabase.rpc("provision_owner_organization", {
        p_actor: input.actorId, p_user: user.id, p_name: input.displayName, p_plan: input.planId,
      });
  } catch (error) {
    console.error("Owner provisioning outcome unknown:", error);
    return { status: 502, body: {
      error: "Estado da criação desconhecido; reconcilie a conta antes de repetir.",
      userId: user.id, partial: true,
    } };
  }
  if (result.error) {
    if (!/^[0-9A-Z]{5}$/.test(result.error.code || "")) {
      return { status: 502, body: {
        error: "Estado da criação desconhecido; reconcilie a conta antes de repetir.",
        userId: user.id, partial: true,
      } };
    }
    try {
      const cleanup = await supabase.auth.admin.deleteUser(user.id);
      if (cleanup.error) throw cleanup.error;
    } catch (error) {
      console.error("Owner Auth compensation failed:", error);
      return { status: 502, body: {
        error: "A criação falhou e não foi possível remover a conta Auth; reconcilie antes de repetir.",
        userId: user.id, partial: true,
      } };
    }
    return {
      status: input.organizationId && result.error.code === "P0001" ? 409 : 500,
      body: { error: "A criação falhou; a conta Auth foi removida." },
    };
  }
  if (typeof result.data !== "string") {
    return { status: 502, body: {
      error: "Resposta de criação inválida; reconcilie a conta antes de repetir.",
      userId: user.id, partial: true,
    } };
  }
  return { status: 201, body: {
    id: user.id, email: user.email, displayName: input.displayName,
    role: "owner", deviceIds: input.deviceIds || [], organizationId: result.data,
  } };
}
