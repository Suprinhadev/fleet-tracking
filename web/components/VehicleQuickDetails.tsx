"use client";

import type { ReactNode } from "react";

export type VehicleDisplayState =
  | "moving"
  | "parked"
  | "idle"
  | "offline"
  | "stale"
  | "unknown";

export type VehicleTechnicalField = {
  label: string;
  value: string;
};

type Props = {
  name: string;
  plate?: string | null;
  state: VehicleDisplayState;
  stateLabel: string;
  stateIcon: ReactNode;
  speedKmh: number | null;
  stateDuration?: string;
  lastUpdate: string;
  address?: string | null;
  warning?: string | null;
  technicalFields?: VehicleTechnicalField[];
  missingTechnicalFields?: string[];
  onViewProfile?: () => void;
  compact?: boolean;
};

export default function VehicleQuickDetails({
  name,
  plate,
  state,
  stateLabel,
  stateIcon,
  speedKmh,
  stateDuration = "—",
  lastUpdate,
  address,
  warning,
  technicalFields = [],
  missingTechnicalFields = [],
  onViewProfile,
  compact = false,
}: Props) {
  return (
    <div className={`vehicle-quick-details ${state}${compact ? " map-popup" : ""}`}>
      <header>
        <div>
          <strong>{name}</strong>
          <span className={!plate ? "no-plate" : ""}>{plate || "Sem matrícula"}</span>
        </div>
        <span className={`vehicle-quick-state ${state}`}>
          {stateIcon}
          {stateLabel}
        </span>
      </header>
      {!compact && warning && (
        <p className="vehicle-quick-warning" role="status">{warning}</p>
      )}
      <dl>
        <div>
          <dt>Velocidade</dt>
          <dd>{speedKmh === null ? "—" : `${speedKmh.toFixed(1)} km/h`}</dd>
        </div>
        <div title="Histórico de estado ainda não disponível">
          <dt>Tempo neste estado</dt>
          <dd>{stateDuration}</dd>
        </div>
        <div>
          <dt>Última actualização</dt>
          <dd>{lastUpdate}</dd>
        </div>
        {address && (
          <div className="vehicle-quick-address">
            <dt>Morada</dt>
            <dd>{address}</dd>
          </div>
        )}
      </dl>
      {!compact && technicalFields.length > 0 && (
        <div className="vehicle-quick-technical">
          <strong>Dados do rastreador</strong>
          <dl>
            {technicalFields.map((field) => (
              <div key={field.label}>
                <dt>{field.label}</dt>
                <dd>{field.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {!compact && missingTechnicalFields.length > 0 && (
        <p className="vehicle-quick-missing">
          Este rastreador não envia {missingTechnicalFields.join(", ")}.
        </p>
      )}
      {onViewProfile && (
        <button
          type="button"
          className="vehicle-quick-profile"
          onClick={onViewProfile}
        >
          Ver ficha
        </button>
      )}
    </div>
  );
}
