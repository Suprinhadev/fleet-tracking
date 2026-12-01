"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import { browserSupabase } from "../../lib/supabase";

export default function ResetPasswordPage() {
  const supabase = useMemo(() => browserSupabase(), []);
  const [checkingSession, setCheckingSession] = useState(true);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [pageError, setPageError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updated, setUpdated] = useState(false);

  useEffect(() => {
    if (!supabase) {
      setPageError("Configuração Supabase em falta.");
      setCheckingSession(false);
      return;
    }

    let active = true;
    let recoverySessionSeen = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" && session) {
        recoverySessionSeen = true;
        setRecoveryReady(true);
        setPageError("");
      }
    });

    const checkSession = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!active) return;
        if (error) {
          setPageError("Não foi possível validar o link de recuperação.");
        } else if (data.session || recoverySessionSeen) {
          setRecoveryReady(true);
        } else {
          setPageError("Este link de recuperação é inválido ou expirou. Solicite um novo link.");
        }
      } catch {
        if (active) setPageError("Não foi possível validar o link de recuperação.");
      } finally {
        if (active) setCheckingSession(false);
      }
    };

    void checkSession();
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  async function updatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !recoveryReady || saving) return;
    if (password.length < 12) {
      setPageError("A senha deve ter pelo menos 12 caracteres.");
      return;
    }
    if (password !== confirmation) {
      setPageError("A senha e a confirmação não coincidem.");
      return;
    }

    setPageError("");
    setSaving(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setPageError(`Não foi possível atualizar a senha: ${error.message}`);
        return;
      }
      setUpdated(true);
    } catch (error) {
      const detail = error instanceof Error ? ` ${error.message}` : "";
      setPageError(`Falha de comunicação ao atualizar a senha.${detail}`);
    } finally {
      setSaving(false);
    }
  }

  const passwordToggle = (
    <button
      type="button"
      className="login-password-toggle"
      aria-label={passwordVisible ? "Ocultar senhas" : "Mostrar senhas"}
      aria-pressed={passwordVisible}
      title={passwordVisible ? "Ocultar senhas" : "Mostrar senhas"}
      onClick={() => setPasswordVisible((visible) => !visible)}
      disabled={saving}
    >
      {passwordVisible
        ? <EyeOff size={17} aria-hidden="true" />
        : <Eye size={17} aria-hidden="true" />}
    </button>
  );

  return (
    <main className="login-shell">
      <section className="login-card" aria-labelledby="reset-password-title">
        <div className="login-card-brand" aria-label="AiConnect Fleet Tracking">
          <span className="login-card-brand-name">AiConnect</span>
          <span className="login-card-brand-divider" aria-hidden="true" />
          <span className="login-card-brand-product">FLEET TRACKING</span>
        </div>
        <div>
          <p className="eyebrow">RECUPERAR ACESSO</p>
          <h1 id="reset-password-title">
            {updated ? "Senha atualizada" : "Definir nova senha"}
          </h1>
          <p className="muted">
            {updated
              ? "A sua senha foi alterada com sucesso."
              : "Escolha uma senha segura com pelo menos 12 caracteres."}
          </p>
        </div>

        {checkingSession ? (
          <p className="login-recovery-success" role="status" aria-live="polite">
            A validar o link de recuperação…
          </p>
        ) : updated ? (
          <Link className="login-text-button" href="/">
            Continuar para a plataforma
          </Link>
        ) : !recoveryReady ? (
          <div className="login-recovery-success">
            <p className="form-error" role="alert">{pageError}</p>
            <Link className="login-text-button" href="/">
              Voltar para iniciar sessão
            </Link>
          </div>
        ) : (
          <form onSubmit={updatePassword}>
            <div className="login-password-group">
              <label htmlFor="new-password">Nova senha</label>
              <div className="login-password-control">
                <input
                  id="new-password"
                  type={passwordVisible ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={12}
                  required
                  disabled={saving}
                />
                {passwordToggle}
              </div>
            </div>
            <div className="login-password-group">
              <label htmlFor="confirm-password">Confirmar senha</label>
              <div className="login-password-control">
                <input
                  id="confirm-password"
                  type={passwordVisible ? "text" : "password"}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  autoComplete="new-password"
                  minLength={12}
                  required
                  disabled={saving}
                />
                {passwordToggle}
              </div>
            </div>
            {pageError && <p className="form-error" role="alert">{pageError}</p>}
            <button
              className="primary-button"
              type="submit"
              disabled={saving}
              aria-busy={saving}
            >
              {saving ? "A atualizar senha…" : "Atualizar senha"}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
