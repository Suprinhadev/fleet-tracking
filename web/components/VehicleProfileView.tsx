"use client";

import {
  Activity,
  Bell,
  CalendarDays,
  FileText,
  Navigation,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { ReactNode } from "react";
import type { TripReport } from "../lib/trips";
import type { VehicleDisplayState } from "./VehicleQuickDetails";

export type VehicleProfileTab = "summary" | "trips" | "alerts" | "audit";

export type VehicleProfileAlert = {
  type: string;
  event_time: string;
  status: string;
  notes?: string | null;
};

export type VehicleProfileAuditEntry = {
  action: string;
  actor: string;
  createdAt: string;
};

type Props = {
  vehicle: {
    id: number;
    name: string;
    plate?: string | null;
    brand?: string | null;
    model?: string | null;
    year?: number | null;
    color?: string | null;
    ownerName?: string | null;
    category?: string | null;
    vehicleType?: string | null;
    vehicleTypeLabel?: string;
    status?: string | null;
    registrationStatus?: string | null;
  };
  speedLimitKmh?: number | null;
  speedLimitSource?: string;
  onManageSpeedLimit?: () => void;
  sensitiveFields?: Array<{ label: string; value: string }>;
  tab: VehicleProfileTab;
  onTabChange: (tab: VehicleProfileTab) => void;
  position: {
    speedKmh: number | null;
    lastUpdate: string;
    address?: string | null;
    coordinates?: string;
    warning?: string | null;
  };
  stateLabel: string;
  state: VehicleDisplayState;
  stateIcon: ReactNode;
  trips: TripReport[];
  tripsLoading: boolean;
  tripsError?: string;
  onRefreshTrips: () => void;
  alerts: VehicleProfileAlert[];
  alertsLoading: boolean;
  alertsError?: string;
  audit: VehicleProfileAuditEntry[];
  auditLoading: boolean;
  auditError?: string;
  showTrips: boolean;
  showAlerts: boolean;
  showAudit: boolean;
};

function formatDate(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString("pt-MZ")
    : "Data não disponível";
}

function labelFromCode(value: string): string {
  return value
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase("pt-MZ") + word.slice(1))
    .join(" ");
}

export default function VehicleProfileView({
  vehicle,
  speedLimitKmh = null,
  speedLimitSource = "Padrão global Traccar",
  onManageSpeedLimit,
  sensitiveFields = [],
  tab,
  onTabChange,
  position,
  stateLabel,
  state,
  stateIcon,
  trips,
  tripsLoading,
  tripsError,
  onRefreshTrips,
  alerts,
  alertsLoading,
  alertsError,
  audit,
  auditLoading,
  auditError,
  showTrips,
  showAlerts,
  showAudit,
}: Props) {
  const tabs: Array<{ id: VehicleProfileTab; label: string; icon: typeof Navigation }> = [
    { id: "summary", label: "Resumo", icon: Navigation },
    ...(showTrips ? [{ id: "trips" as const, label: "Viagens", icon: Activity }] : []),
    ...(showAlerts ? [{ id: "alerts" as const, label: "Alertas", icon: Bell }] : []),
    ...(showAudit ? [{ id: "audit" as const, label: "Auditoria", icon: ShieldCheck }] : []),
  ];

  return (
    <div className="vehicle-profile-page">
      <nav className="vehicle-profile-tabs" role="tablist" aria-label="Separadores da ficha do veículo">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? "active" : ""}
            key={id}
            onClick={() => onTabChange(id)}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>

      {tab === "summary" && (
        <section className="vehicle-profile-content" role="tabpanel">
          {position.warning && (
            <p className="vehicle-profile-warning" role="status">{position.warning}</p>
          )}
          <article className="vehicle-profile-card">
            <header className="vehicle-profile-card-heading">
              <div>
                <p className="eyebrow">IDENTIFICAÇÃO DO VEÍCULO</p>
                <h2>{vehicle.name || "—"}</h2>
                <p>{vehicle.plate || "—"}</p>
              </div>
              <span className={`vehicle-profile-state ${state}`}>
                {stateIcon}
                {stateLabel || "—"}
              </span>
            </header>
            <dl className="vehicle-profile-fields">
              <div><dt>Marca</dt><dd>{vehicle.brand || "—"}</dd></div>
              <div><dt>Modelo</dt><dd>{vehicle.model || "—"}</dd></div>
              <div><dt>Ano</dt><dd>{vehicle.year ?? "—"}</dd></div>
              <div><dt>Cor</dt><dd>{vehicle.color || "—"}</dd></div>
              <div><dt>Proprietário / cliente</dt><dd>{vehicle.ownerName || "—"}</dd></div>
              <div><dt>Tipo</dt><dd>{vehicle.vehicleTypeLabel || "—"}</dd></div>
              <div>
                <dt>Estado do cadastro</dt>
                <dd>
                  {vehicle.registrationStatus === "suspended"
                    ? "Suspenso"
                    : vehicle.registrationStatus === "inactive"
                      ? "Inativo"
                      : vehicle.registrationStatus === "active"
                        ? "Ativo"
                        : "—"}
                </dd>
              </div>
              <div>
                <dt>Ligação ao Traccar</dt>
                <dd>
                  {vehicle.status === "online"
                    ? "Online"
                    : vehicle.status === "offline"
                      ? "Offline"
                      : "—"}
                </dd>
              </div>
              {sensitiveFields.map((field) => (
                <div key={field.label}><dt>{field.label}</dt><dd>{field.value || "—"}</dd></div>
              ))}
            </dl>
          </article>
          <article className="vehicle-profile-card">
            <header className="vehicle-profile-card-heading">
              <div>
                <p className="eyebrow">ÚLTIMA POSIÇÃO</p>
                <h2>Estado e localização</h2>
              </div>
            </header>
            <dl className="vehicle-profile-fields">
              <div><dt>Velocidade</dt><dd>{position.speedKmh === null ? "—" : `${position.speedKmh.toFixed(1)} km/h`}</dd></div>
              <div><dt>Tempo neste estado</dt><dd title="Histórico de estado ainda não disponível">—</dd></div>
              <div><dt>Última actualização</dt><dd>{position.lastUpdate}</dd></div>
              <div>
                <dt>Coordenadas da última posição</dt>
                <dd>{position.coordinates || "—"}</dd>
              </div>
              <div className="vehicle-profile-address">
                <dt>Morada</dt>
                <dd>{position.address || "—"}</dd>
              </div>
            </dl>
          </article>
        </section>
      )}

      {tab === "trips" && (
        <section className="vehicle-profile-content" role="tabpanel">
          <article className="vehicle-profile-card">
            <header className="vehicle-profile-card-heading">
              <div><p className="eyebrow">HISTÓRICO</p><h2>Viagens recentes</h2></div>
              <button type="button" className="secondary-button" onClick={onRefreshTrips} disabled={tripsLoading}>
                <RefreshCw size={15} aria-hidden="true" />
                Actualizar
              </button>
            </header>
            {tripsError ? <p className="vehicle-profile-error" role="alert">{tripsError}</p>
              : tripsLoading ? <p className="vehicle-profile-muted">A carregar viagens…</p>
                : trips.length === 0 ? <p className="vehicle-profile-muted">Sem viagens no período seleccionado.</p>
                  : (
                    <ol className="vehicle-profile-list">
                      {trips.map((trip, index) => (
                        <li key={`${trip.startTime}-${index}`}>
                          <span className="vehicle-profile-list-icon"><CalendarDays size={17} aria-hidden="true" /></span>
                          <div>
                            <strong>{formatDate(trip.startTime)}</strong>
                            <small>
                              Fim: {formatDate(trip.endTime)}
                              {trip.valid && trip.distanceMeters !== null
                                ? ` · ${(trip.distanceMeters / 1000).toFixed(2)} km`
                                : " · Dados de distância indisponíveis"}
                            </small>
                          </div>
                          <span className={`vehicle-profile-badge ${trip.valid ? "valid" : "invalid"}`}>
                            {trip.valid ? "Válida" : "Dados inválidos"}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
          </article>
        </section>
      )}

      {tab === "alerts" && (
        <section className="vehicle-profile-content" role="tabpanel">
          <article className="vehicle-profile-card">
            <header className="vehicle-profile-card-heading">
              <div><p className="eyebrow">REGRA CONFIGURADA</p><h2>Excesso de velocidade</h2></div>
              {onManageSpeedLimit && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onManageSpeedLimit}
                >
                  Gerir regra
                </button>
              )}
            </header>
            <dl className="vehicle-profile-fields">
              <div>
                <dt>Limite efectivo</dt>
                <dd>{speedLimitKmh === null ? "Padrão do Traccar" : `${speedLimitKmh} km/h`}</dd>
              </div>
              <div><dt>Origem</dt><dd>{speedLimitSource}</dd></div>
            </dl>
          </article>
          <article className="vehicle-profile-card">
            <header className="vehicle-profile-card-heading">
              <div><p className="eyebrow">EVENTOS</p><h2>Alertas do veículo</h2></div>
            </header>
            {alertsError ? <p className="vehicle-profile-error" role="alert">{alertsError}</p>
              : alertsLoading ? <p className="vehicle-profile-muted">A carregar alertas…</p>
                : alerts.length === 0 ? <p className="vehicle-profile-muted">Sem alertas registados para este veículo.</p>
                  : (
                    <ol className="vehicle-profile-list">
                      {alerts.map((alert, index) => (
                        <li key={`${alert.event_time}-${index}`}>
                          <span className="vehicle-profile-list-icon"><Bell size={17} aria-hidden="true" /></span>
                          <div>
                            <strong>{labelFromCode(alert.type)}</strong>
                            <small>{formatDate(alert.event_time)}{alert.notes ? ` · ${alert.notes}` : ""}</small>
                          </div>
                          <span className="vehicle-profile-badge">{labelFromCode(alert.status)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
          </article>
        </section>
      )}

      {tab === "audit" && (
        <section className="vehicle-profile-content" role="tabpanel">
          <article className="vehicle-profile-card">
            <header className="vehicle-profile-card-heading">
              <div><p className="eyebrow">REGISTO DE ACÇÕES</p><h2>Auditoria do veículo</h2></div>
            </header>
            {auditError ? <p className="vehicle-profile-error" role="alert">{auditError}</p>
              : auditLoading ? <p className="vehicle-profile-muted">A carregar auditoria…</p>
                : audit.length === 0 ? <p className="vehicle-profile-muted">Sem acções de auditoria registadas para este veículo.</p>
                  : (
                    <ol className="vehicle-profile-list">
                      {audit.map((entry, index) => (
                        <li key={`${entry.createdAt}-${index}`}>
                          <span className="vehicle-profile-list-icon"><FileText size={17} aria-hidden="true" /></span>
                          <div>
                            <strong>{entry.action}</strong>
                            <small>{entry.actor} · {formatDate(entry.createdAt)}</small>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
          </article>
        </section>
      )}
    </div>
  );
}