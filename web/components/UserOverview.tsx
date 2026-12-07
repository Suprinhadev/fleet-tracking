"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { browserSupabase } from "../lib/supabase";
import { Drawer } from "./DashboardUI";

type UserOverviewData = {
  id: string;
  displayName: string | null;
  email: string | null;
  contact: string | null;
  whatsapp: string | null;
  role: string;
  organizationId: string | null;
  organizationName: string | null;
  disabled: boolean;
  vehicles: Array<{ id: number; name: string }>;
  vehiclesRestricted: boolean;
  recentAudit: Array<{
    id: number;
    action: string;
    entity_type: string;
    entity_id: string | null;
    user_id: string | null;
    created_at: string;
  }>;
};

function valueOrMissing(value: string | null) {
  return value?.trim() || "Não informado";
}

export default function UserOverview({
  userId,
  onClose,
  roleLabel,
  actionLabel,
  entityLabel,
  formatDate,
}: {
  userId: string;
  onClose: () => void;
  roleLabel: (role: string) => string;
  actionLabel: (action: string) => string;
  entityLabel: (entity: string) => string;
  formatDate: (date: string) => string;
}) {
  const [overview, setOverview] = useState<UserOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = contentRef.current?.closest<HTMLElement>('[role="dialog"]');
    const closeButton = dialog?.querySelector<HTMLButtonElement>(".vehicle-modal-heading button");
    closeButton?.focus();
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !dialog) return;
      const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
      if (!buttons.length) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keepFocus);
    return () => document.removeEventListener("keydown", keepFocus);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const load = async () => {
      setLoading(true);
      setError("");
      setOverview(null);
      try {
        const supabase = browserSupabase();
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!supabase || !baseUrl) throw new Error("Configuração da API indisponível.");
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (!active) return;
        if (sessionError || !data.session?.access_token) {
          throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
        }
        const response = await fetch(`${baseUrl}/api/access/users/${encodeURIComponent(userId)}/overview`, {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          if (response.status === 401) throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
          if (response.status === 403) throw new Error("Não tens permissão para consultar esta ficha.");
          if (response.status === 404) throw new Error("Utilizador não encontrado ou fora do âmbito permitido.");
          if (response.status === 429) throw new Error("Demasiadas tentativas. Aguarde e tente novamente.");
          throw new Error(`Não foi possível carregar a ficha (HTTP ${response.status}).`);
        }
        const result = await response.json().catch(() => {
          throw new Error("Resposta inválida da API.");
        }) as UserOverviewData;
        if (!result || !Array.isArray(result.vehicles) || !Array.isArray(result.recentAudit) ||
            typeof result.vehiclesRestricted !== "boolean") {
          throw new Error("Resposta inválida da API.");
        }
        if (active) setOverview(result);
      } catch (cause) {
        if (active && !controller.signal.aborted) {
          setError(cause instanceof TypeError
            ? "Falha de comunicação ao carregar a ficha."
            : cause instanceof Error ? cause.message : "Não foi possível carregar a ficha.");
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [userId, attempt]);

  return createPortal(
    <Drawer open title="Ficha do utilizador" closeLabel="Fechar ficha" className="user-overview-drawer" onClose={onClose}>
      <div className="user-overview" ref={contentRef}>
        {loading ? <p role="status">A carregar ficha…</p> : error ? (
          <>
            <p className="form-error" role="alert">{error}</p>
            <button type="button" className="secondary-button" onClick={() => {
              contentRef.current?.closest<HTMLElement>('[role="dialog"]')
                ?.querySelector<HTMLButtonElement>(".vehicle-modal-heading button")?.focus();
              setAttempt((value) => value + 1);
            }}>
              Tentar novamente
            </button>
          </>
        ) : overview && (
          <>
            <section className="user-overview-section">
              <h3>Identidade e estado</h3>
              <dl className="user-overview-details">
                <div><dt>Nome</dt><dd>{valueOrMissing(overview.displayName)}</dd></div>
                <div><dt>Email</dt><dd>{valueOrMissing(overview.email)}</dd></div>
                <div><dt>Contacto</dt><dd>{valueOrMissing(overview.contact)}</dd></div>
                <div><dt>WhatsApp</dt><dd>{valueOrMissing(overview.whatsapp)}</dd></div>
                <div><dt>Papel</dt><dd>{roleLabel(overview.role)}</dd></div>
                <div><dt>Organização</dt><dd>{valueOrMissing(overview.organizationName)}</dd></div>
                <div><dt>Estado</dt><dd>{overview.disabled ? "Desativado" : "Ativo"}</dd></div>
              </dl>
            </section>
            <section className="user-overview-section">
              <h3>Veículos atribuídos</h3>
              {overview.vehiclesRestricted ? (
                <p>Não tens permissão para ver os veículos atribuídos.</p>
              ) : overview.vehicles.length === 0 ? (
                <p>Sem veículos atribuídos</p>
              ) : (
                <ul>{overview.vehicles.map((vehicle) => <li key={vehicle.id}>{vehicle.name}</li>)}</ul>
              )}
            </section>
            <section className="user-overview-section">
              <h3>Ações recentes da auditoria</h3>
              {overview.recentAudit.length === 0 ? <p>Sem ações recentes registadas</p> : (
                <ul className="user-overview-audit">
                  {overview.recentAudit.slice(0, 20).map((entry) => (
                    <li key={entry.id}>
                      <strong>{actionLabel(entry.action)}</strong>
                      <span>{entityLabel(entry.entity_type)}{entry.entity_id ? ` · ${entry.entity_id}` : ""}</span>
                      <time dateTime={entry.created_at}>{formatDate(entry.created_at)}</time>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </Drawer>,
    document.body,
  );
}
