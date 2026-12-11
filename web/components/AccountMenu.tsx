"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Settings, UserRound } from "lucide-react";
import { browserSupabase } from "../lib/supabase";
import { ConfirmDialog, Drawer } from "./DashboardUI";

export type Profile = {
  id: string;
  userId?: string;
  displayName: string | null;
  email: string | null;
  contact: string | null;
  whatsapp: string | null;
  emailVerificationRequired: boolean;
  role?: string | null;
  organizationId?: string | null;
  organizationName?: string | null;
};

type ProfileUpdate = {
  displayName?: string;
  email?: string;
  contact?: string | null;
  whatsapp?: string | null;
};

export default function AccountMenu({
  name,
  role,
  initials,
  onNameChange,
  onProfileChange,
}: {
  name: string;
  role: string;
  initials: string;
  onNameChange: (name: string) => void;
  onProfileChange: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [panel, setPanel] = useState<"profile" | "account" | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileFormVersion, setProfileFormVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);

  async function request(path: string, method: "GET" | "PUT" | "POST", body?: object) {
    const supabase = browserSupabase();
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!supabase || !baseUrl) throw new Error("Configuração da conta indisponível.");
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !data.session?.access_token) {
      throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
    }
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/api/access/me/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${data.session.access_token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
      });
    } catch {
      throw new Error(method === "GET"
        ? "Falha de comunicação ao carregar o perfil."
        : "Falha de comunicação. A alteração pode ter sido aplicada; verifique antes de tentar novamente.");
    }
    if (!response.ok) {
      if (response.status === 429) throw new Error("Demasiadas tentativas. Aguarde e tente novamente.");
      if (response.status === 401) {
        const payload = await response.json().catch(() => null) as { error?: unknown } | null;
        if (path === "password" && payload?.error === "Password atual inválida") {
          throw new Error("Password atual inválida.");
        }
        throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
      }
      if (path === "password" && response.status === 500) {
        throw new Error('A password pode ter sido alterada sem terminar as outras sessões. Verifique a password e utilize "Terminar outras sessões" para solicitar a revogação.');
      }
      if (method !== "GET") {
        throw new Error("Não foi possível concluir o pedido. A alteração pode ter sido parcialmente aplicada; verifique antes de tentar novamente.");
      }
      throw new Error(`Não foi possível carregar o perfil (HTTP ${response.status}).`);
    }
    return response;
  }

  async function loadProfile() {
    setLoading(true);
    setError("");
    try {
      const response = await request("profile", "GET");
      setProfile(await response.json() as Profile);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha de comunicação ao carregar o perfil.");
    } finally {
      setLoading(false);
    }
  }

  function openPanel(next: "profile" | "account") {
    setMenuOpen(false);
    setPanel(next);
    setError("");
    setNotice("");
    setProfile(null);
    if (next === "profile") void loadProfile();
  }

  function closePanel() {
    setPanel(null);
    setProfile(null);
    setError("");
    setNotice("");
    triggerRef.current?.focus();
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile || loading) return;
    const form = new FormData(event.currentTarget);
    const displayName = String(form.get("displayName") || "").trim();
    const email = String(form.get("email") || "").trim();
    const contact = String(form.get("contact") || "").trim() || null;
    const whatsapp = String(form.get("whatsapp") || "").trim() || null;
    if (displayName.length < 2) {
      setError("O nome deve ter pelo menos 2 caracteres.");
      return;
    }
    const update: ProfileUpdate = {};
    if (displayName !== profile.displayName) update.displayName = displayName;
    if (email.toLowerCase() !== (profile.email || "").toLowerCase()) update.email = email;
    if (contact !== profile.contact) update.contact = contact;
    if (whatsapp !== profile.whatsapp) update.whatsapp = whatsapp;
    if (!Object.keys(update).length) {
      setNotice("Não há alterações para guardar.");
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const response = await request("profile", "PUT", update);
      const updated = await response.json() as Profile;
      setProfile({
        ...updated,
        emailVerificationRequired: updated.emailVerificationRequired || profile.emailVerificationRequired,
      });
      setProfileFormVersion((version) => version + 1);
      if (updated.displayName) onNameChange(updated.displayName);
      setNotice(updated.emailVerificationRequired
        ? "Perfil guardado. Confirme a alteração de email através das instruções recebidas."
        : "Perfil guardado.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha de comunicação ao guardar o perfil.");
    } finally {
      setLoading(false);
      onProfileChange();
    }
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const currentPassword = String(form.get("currentPassword") || "");
    const newPassword = String(form.get("newPassword") || "");
    if (newPassword !== String(form.get("confirmPassword") || "")) {
      setError("A confirmação da nova password não coincide.");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    try {
      await request("password", "POST", { currentPassword, newPassword });
      formElement.reset();
      setNotice("Password alterada. Foi solicitada a revogação das outras sessões.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha de comunicação ao alterar a password.");
    } finally {
      setLoading(false);
    }
  }

  async function revokeSessions() {
    setConfirmRevoke(false);
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const response = await request("revoke-sessions", "POST", { keepCurrent: true });
      const result = await response.json() as { currentSessionKept: boolean };
      setNotice(result.currentSessionKept
        ? "Revogação das outras sessões solicitada. A sessão atual foi mantida."
        : "Revogação solicitada. A sessão atual pode ter sido terminada.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha de comunicação ao terminar sessões.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="account-menu" ref={menuRef}>
      <button
        type="button"
        className="profile-button"
        ref={triggerRef}
        aria-label={`Menu de conta: ${name}, ${role}`}
        aria-expanded={menuOpen}
        aria-controls="account-menu-options"
        onClick={() => setMenuOpen((open) => !open)}
      >
        <div className="avatar" aria-hidden="true">{initials}</div>
        <div><strong>{name}</strong><span>{role}</span></div>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {menuOpen && (
        <div id="account-menu-options" className="account-menu-options">
          <div className="account-menu-identity"><strong>{name}</strong><span>{role}</span></div>
          <button type="button" onClick={() => openPanel("profile")}><UserRound size={17} aria-hidden="true" />Editar perfil</button>
          <button type="button" onClick={() => openPanel("account")}><Settings size={17} aria-hidden="true" />Gerir conta</button>
        </div>
      )}
      {panel && createPortal(
        <>
          <Drawer
            open
            title={panel === "profile" ? "Editar perfil" : "Gerir conta"}
            closeLabel="Fechar conta"
            className="account-drawer"
            closeDisabled={loading}
            onClose={closePanel}
          >
            {panel === "profile" ? (
              profile ? (
                <form key={profileFormVersion} className="vehicle-form" onSubmit={saveProfile}>
                  <label>Nome<input name="displayName" required minLength={2} maxLength={100} defaultValue={profile.displayName || ""} autoComplete="name" autoFocus /></label>
                  <label>Email<input name="email" type="email" required defaultValue={profile.email || ""} autoComplete="email" /></label>
                  <label>Contacto<input name="contact" maxLength={40} defaultValue={profile.contact || ""} autoComplete="tel" /></label>
                  <label>WhatsApp<input name="whatsapp" maxLength={40} defaultValue={profile.whatsapp || ""} /></label>
                  <p className="account-notice">Alterar o email requer confirmação; verifique as instruções recebidas.</p>
                  {profile.emailVerificationRequired && <p className="account-notice">Existe uma alteração de email a aguardar confirmação.</p>}
                  {error && <p className="form-error" role="alert">{error}</p>}
                  {notice && <p className="account-notice" role="status">{notice}</p>}
                  <div className="vehicle-form-actions"><button type="submit" className="primary-button" disabled={loading}>{loading ? "A guardar…" : "Guardar perfil"}</button></div>
                </form>
              ) : (
                <div className="account-panel">
                  {loading ? <p>A carregar perfil…</p> : <><p className="form-error" role="alert">{error}</p><button type="button" className="secondary-button" onClick={loadProfile} autoFocus>Tentar novamente</button></>}
                </div>
              )
            ) : (
              <div className="account-panel">
                <form className="vehicle-form account-password-form" onSubmit={changePassword}>
                  <label>Password atual<input name="currentPassword" type="password" required maxLength={128} autoComplete="current-password" autoFocus /></label>
                  <label>Nova password<input name="newPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" /></label>
                  <label>Confirmar nova password<input name="confirmPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" /></label>
                  <div className="vehicle-form-actions"><button type="submit" className="primary-button" disabled={loading}>Alterar password</button></div>
                </form>
                <p>A revogação limita sessões e tokens observados pela API; não elimina fisicamente os refresh tokens.</p>
                <button type="button" className="secondary-button" disabled={loading} onClick={() => setConfirmRevoke(true)}>Terminar outras sessões</button>
                {error && <p className="form-error" role="alert">{error}</p>}
                {notice && <p className="account-notice" role="status">{notice}</p>}
              </div>
            )}
          </Drawer>
          <ConfirmDialog
            open={confirmRevoke}
            title="Terminar outras sessões?"
            description="Será solicitada a revogação das outras sessões, mantendo a atual quando possível."
            confirmLabel="Confirmar"
            onCancel={() => setConfirmRevoke(false)}
            onConfirm={revokeSessions}
          />
        </>,
        document.body,
      )}
    </div>
  );
}
