"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { RotateCcw, X } from "lucide-react";

type PageHeaderProps = {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
  status?: ReactNode;
};

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
  status,
}: PageHeaderProps) {
  return (
    <header className="page-heading">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {description && <p className="page-heading-description">{description}</p>}
      </div>
      <div className="page-heading-actions">
        {status}
        {action}
      </div>
    </header>
  );
}

export function RefreshStatus({
  updatedAt,
  loading,
  error,
  errorMessage,
  onRefresh,
}: {
  updatedAt: number | null;
  loading: boolean;
  error: boolean;
  errorMessage: string;
  onRefresh: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const ageSeconds = updatedAt === null
    ? null
    : Math.max(0, Math.floor((now - updatedAt) / 1000));

  return (
    <div className={`data-refresh-status${error ? " error" : ""}`}>
      <span role={error ? "status" : undefined} aria-live={error ? "polite" : "off"}>
        {error
          ? errorMessage || "Falha ao actualizar"
          : ageSeconds === null
            ? "A carregar dados…"
            : `Actualizado há ${ageSeconds} s`}
      </span>
      <button
        type="button"
        className="data-refresh-button"
        onClick={onRefresh}
        disabled={loading}
        aria-label="Actualizar dados"
        title={error ? "Tentar actualizar dados" : "Actualizar dados da frota"}
      >
        <RotateCcw size={15} aria-hidden="true" />
        <span>{loading ? "A actualizar…" : "Actualizar"}</span>
      </button>
    </div>
  );
}

type KpiCardProps = {
  icon: ReactNode;
  label: ReactNode;
  value: ReactNode;
  tone?: "red" | "green" | "amber" | "navy" | "moving" | "parked" | "idle" | "unreliable";
  note?: ReactNode;
  variant?: "standard" | "overview";
};

export function KpiCard({
  icon,
  label,
  value,
  tone = "red",
  note,
  variant = "standard",
}: KpiCardProps) {
  const overview = variant === "overview";
  return (
    <article className={overview ? "overview-kpi-card" : "metric-card"}>
      <span
        className={overview ? `overview-kpi-icon ${tone}` : `metric-icon ${tone}`}
        aria-hidden="true"
      >
        {icon}
      </span>
      <div>
        <span className={overview ? "overview-kpi-label" : "metric-card-label"}>
          {label}
        </span>
        <strong>{value}</strong>
        {note && <small>{note}</small>}
      </div>
    </article>
  );
}

type EmptyStateProps = {
  icon: ReactNode;
  title?: string;
  description: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
};

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className = "",
}: EmptyStateProps) {
  return (
    <div className={`section-placeholder${compact ? " compact" : ""} ${className}`.trim()}>
      <span className="empty-state-icon" aria-hidden="true">{icon}</span>
      {title && <h2>{title}</h2>}
      <p>{description}</p>
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

export function ResponsiveTable({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div className="responsive-table-wrap" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

type DrawerProps = {
  open: boolean;
  eyebrow?: string;
  title: string;
  titleId?: string;
  closeLabel: string;
  className?: string;
  backdropClassName?: string;
  closeDisabled?: boolean;
  onClose: () => void;
  children: ReactNode;
};

export function Drawer({
  open,
  eyebrow,
  title,
  titleId,
  closeLabel,
  className = "",
  backdropClassName = "",
  closeDisabled = false,
  onClose,
  children,
}: DrawerProps) {
  const generatedTitleId = useId();
  const headingId = titleId || generatedTitleId;
  if (!open) return null;

  return (
    <div
      className={`vehicle-modal-backdrop dashboard-drawer-backdrop ${backdropClassName}`.trim()}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !closeDisabled) onClose();
      }}
    >
      <section
        className={`vehicle-modal dashboard-drawer ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !closeDisabled) onClose();
        }}
      >
        <div className="vehicle-modal-heading">
          <div>
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            <h2 id={headingId}>{title}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={closeLabel}
            disabled={closeDisabled}
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
};

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  if (!open) return null;

  return (
    <div
      className="vehicle-modal-backdrop confirm-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        className="vehicle-modal confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-description"
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      >
        <div className="vehicle-modal-heading">
          <div><h2 id="confirm-dialog-title">{title}</h2></div>
          <button
            type="button"
            className="icon-button"
            onClick={onCancel}
            aria-label="Fechar confirmação"
          >
            <X size={18} />
          </button>
        </div>
        <div className="confirm-dialog-content">
          <p id="confirm-dialog-description">{description}</p>
          {children}
          <div className="confirm-dialog-actions">
            <button type="button" className="secondary-button" onClick={onCancel}>
              Cancelar
            </button>
            <button
              type="button"
              className={destructive ? "danger" : "primary-button"}
              disabled={confirmDisabled}
              onClick={onConfirm}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
