"use client";

import { useEffect, useState } from "react";
import { browserSupabase } from "../lib/supabase";
import type { EditableRole as Role, RolePreset as Preset } from "../lib/role-presets";
import { Drawer } from "./DashboardUI";

const labels: Record<Role, string> = {
  manager: "Gestor",
  dispatcher: "Operador",
  viewer: "Visualizador",
};

export default function RolePresets({ role, organizations, options, onClose }: {
  role: string;
  organizations: { id: string; name: string }[];
  options: readonly (readonly [string, string])[];
  onClose: () => void;
}) {
  const [organizationId, setOrganizationId] = useState("");
  const [presets, setPresets] = useState<Preset[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<Role | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (role === "developer" && !organizationId) {
      setPresets([]);
      return;
    }
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      setMessage("");
      setPresets([]);
      try {
        const client = browserSupabase();
        if (!client) throw new Error("Sessão ou API indisponível.");
        const { data } = await client.auth.getSession();
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!data.session?.access_token || !baseUrl) throw new Error("Sessão ou API indisponível.");
        const query = organizationId ? `?${new URLSearchParams({ organizationId })}` : "";
        const response = await fetch(`${baseUrl}/api/access/role-presets${query}`, {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Não foi possível carregar as permissões por papel.");
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" || !("presets" in result) ||
            !Array.isArray(result.presets) || result.presets.length !== 3 ||
            !result.presets.every((item: unknown) => {
              if (!item || typeof item !== "object") return false;
              const value = item as Record<string, unknown>;
              return (value.role === "manager" || value.role === "dispatcher" || value.role === "viewer") &&
                (value.source === "base" || value.source === "default" || value.source === "organization") &&
                Array.isArray(value.permissions) && value.permissions.every((p: unknown) => typeof p === "string");
            })) throw new Error("Resposta de permissões por papel inválida.");
        if (!controller.signal.aborted) setPresets(result.presets as Preset[]);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Falha de comunicação.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [organizationId, role]);

  async function save(preset: Preset) {
    setSaving(preset.role);
    setError("");
    setMessage("");
    try {
      const client = browserSupabase();
      if (!client) throw new Error("Sessão ou API indisponível.");
      const { data } = await client.auth.getSession();
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!data.session?.access_token || !baseUrl) throw new Error("Sessão ou API indisponível.");
      const response = await fetch(`${baseUrl}/api/access/role-presets/${preset.role}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${data.session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...(organizationId ? { organizationId } : {}), permissions: preset.permissions }),
      });
      if (!response.ok) {
        const result: unknown = await response.json();
        throw new Error(result && typeof result === "object" && "error" in result && typeof result.error === "string"
          ? result.error : "Não foi possível guardar o preset.");
      }
      const result: unknown = await response.json();
      if (!result || typeof result !== "object" || !("affectedUsersCount" in result) ||
          typeof result.affectedUsersCount !== "number") throw new Error("Resposta inválida; verifique antes de repetir.");
      setPresets((current) => current.map((item) => item.role === preset.role ? { ...item, source: "organization" } : item));
      setMessage(`Preset guardado. Utilizadores afetados: ${result.affectedUsersCount}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Falha de comunicação; verifique antes de repetir.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <Drawer open eyebrow="GESTÃO DE ACESSOS" title="Permissões por Papel"
      closeLabel="Fechar permissões por papel" onClose={onClose} closeDisabled={saving !== null}>
      {role === "developer" && (
        <label>Organização
          <select value={organizationId} disabled={saving !== null} onChange={(event) => setOrganizationId(event.target.value)}>
            <option value="">Escolha uma organização</option>
            {organizations.map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
          </select>
        </label>
      )}
      <p className="section-note">
        O preset é herdado por utilizadores sem permissões individuais. Permissões personalizadas por utilizador substituem o preset; o plano continua a limitar o acesso.
        A API não identifica a origem das permissões de cada utilizador.
      </p>
      {loading && <p>A carregar permissões…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {presets.map((preset) => (
        <fieldset className="user-device-picker" key={preset.role} disabled={saving !== null}>
          <legend>{labels[preset.role]}</legend>
          <p className="section-note">Origem: {preset.source === "organization" ? "organização" : preset.source === "default" ? "padrão" : "base"}</p>
          <div className="user-device-options">
            {[...options, ...preset.permissions.filter((permission) => !options.some(([key]) => key === permission)).map((permission) => [permission, permission] as const)].map(([permission, label]) => (
              <label className="user-device-option" key={permission}>
                <input type="checkbox" checked={preset.permissions.includes(permission)} onChange={(event) => {
                  setPresets((current) => current.map((item) => item.role !== preset.role ? item : {
                    ...item,
                    permissions: event.target.checked
                      ? [...item.permissions, permission]
                      : item.permissions.filter((value) => value !== permission),
                  }));
                }} />
                <span><strong>{label}</strong></span>
              </label>
            ))}
          </div>
          <button type="button" className="primary-button" onClick={() => void save(preset)}>Guardar {labels[preset.role]}</button>
        </fieldset>
      ))}
    </Drawer>
  );
}
