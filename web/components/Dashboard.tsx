"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Activity,
  BatteryWarning,
  Bell,
  Bike,
  Building2,
  Bus,
  BusFront,
  CarFront,
  ChevronDown,
  CircleGauge,
  Clock3,
  Download,
  Eye,
  EyeOff,
  Gauge,
  Info,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  MapPinned,
  Menu,
  Navigation,
  Pause,
  Pentagon,
  Play,
  Power,
  Printer,
  RotateCcw,
  Route,
  Search,
  ScrollText,
  Settings,
  ShieldCheck,
  Truck,
  Undo2,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { browserSupabase } from "../lib/supabase";
import {
  ConfirmDialog,
  Drawer,
  EmptyState,
  KpiCard,
  PageHeader,
  RefreshStatus,
  ResponsiveTable,
} from "./DashboardUI";
import { getEngineStopBlockReasonForRole } from "../lib/engine-stop";
import { polygonAreaWkt } from "../lib/geofences";
import {
  getVehicleState,
  getLivePositionStatus,
  isValidCoordinates,
  MAX_POSITION_AGE_MS,
  mergeLatestPositions,
} from "../lib/position-state";
import {
  countOpenOverviewAlerts,
  formatOfflineDuration,
  getOverviewAlertCategory,
  getOverviewAttentionVehicles,
  summarizeOverviewFleet,
  type OverviewAlertCategory,
} from "../lib/dashboard-overview";
import {
  buildTripReportCsv,
  normalizeTripReports,
  reportRangeParams,
  summarizeTripReports,
  type TripReport,
  type TripsBatchResponse,
} from "../lib/trips";
import {
  InvalidPlaybackPayloadError,
  normalizePlaybackPoints,
  type PlaybackPoint,
} from "../lib/playback";
import { hasConfirmedSpeedLimit } from "../lib/speed-limit-response";
import { parseRolePresets, type RolePreset } from "../lib/role-presets";
import { mergeDeviceUpdates } from "../lib/device-updates";
import { formatDuration, knotsToKilometersPerHour } from "../lib/units";
import VehicleQuickDetails, {
  type VehicleDisplayState,
  type VehicleTechnicalField,
} from "./VehicleQuickDetails";
import VehicleProfileView, { type VehicleProfileTab } from "./VehicleProfileView";
import AccountMenu, { type Profile } from "./AccountMenu";
import UserOverview from "./UserOverview";
import RolePresets from "./RolePresets";

const TrackerMap = dynamic(() => import("./TrackerMap"), { ssr: false });

type Device = {
  id: number;
  name: string;
  status?: string;
  lastUpdate?: string;
  uniqueId?: string;
  category?: string;
  plate?: string | null;
  brand?: string | null;
  model?: string | null;
  year?: number | null;
  vehicleType?: string | null;
  imei?: string | null;
  ownerName?: string | null;
  color?: string | null;
  photoUrl?: string | null;
  organizationId?: string | null;
  customerOrganizationId?: string | null;
  chassis?: string | null;
  simPhone?: string | null;
  registrationStatus?: "active" | "inactive" | "suspended";
  deletedAt?: string | null;
  deletedBy?: string | null;
  speedLimitKmh?: number | null;
};

type VehicleType = "car" | "truck" | "bus" | "motorcycle" | "van";

const vehicleTypeOptions: Array<{ value: VehicleType; label: string }> = [
  { value: "car", label: "Automóvel" },
  { value: "truck", label: "Camião" },
  { value: "bus", label: "Autocarro" },
  { value: "motorcycle", label: "Motocicleta" },
  { value: "van", label: "Carrinha" },
];

const permissionPresetOptions = [
  { value: "consulta", label: "Consulta" },
  { value: "operacional", label: "Operacional" },
  { value: "completo", label: "Completo" },
] as const;

function getVehicleType(device?: Pick<Device, "vehicleType" | "category"> | null): VehicleType {
  const type = device?.vehicleType || device?.category;
  return vehicleTypeOptions.find((option) => option.value === type)?.value || "car";
}

function getRoleLabel(role: string): string {
  switch (role) {
    case "developer":
      return "Programador";
    case "owner":
      return "Admin";
    case "manager":
      return "Gestor";
    case "dispatcher":
      return "Operador";
    default:
      return "Visualizador";
  }
}

function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0] || "")
    .join("")
    .toUpperCase() || "U";
}

function VehicleTypeIcon({ type, size = 18 }: { type: VehicleType; size?: number }) {
  switch (type) {
    case "truck":
      return <Truck size={size} aria-hidden="true" />;
    case "bus":
      return <BusFront size={size} aria-hidden="true" />;
    case "motorcycle":
      return <Bike size={size} aria-hidden="true" />;
    case "van":
      return <Bus size={size} aria-hidden="true" />;
    default:
      return <CarFront size={size} aria-hidden="true" />;
  }
}

function VehicleTypeSelect({ defaultValue = "car" }: { defaultValue?: string }) {
  const initialType = vehicleTypeOptions.find((option) => option.value === defaultValue)?.value || "car";
  const [type, setType] = useState<VehicleType>(initialType);

  return (
    <label>
      Tipo
      <span className="vehicle-type-control">
        <span className="vehicle-type-preview">
          <VehicleTypeIcon type={type} />
        </span>
        <select
          name="vehicleType"
          value={type}
          onChange={(event) => {
            const option = vehicleTypeOptions.find((item) => item.value === event.target.value);
            if (option) setType(option.value);
          }}
        >
          {vehicleTypeOptions.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </span>
    </label>
  );
}

function InfoTip({ label, children, alignRight = false }: { label: string; children: string; alignRight?: boolean }) {
  return (
    <details className="info-tip">
      <summary aria-label={label} title={label}>
        <Info size={15} aria-hidden="true" />
      </summary>
      <span className={`info-tip-content${alignRight ? " info-tip-content--right" : ""}`}>{children}</span>
    </details>
  );
}

function formValidationMessage(event: React.FormEvent<HTMLFormElement>): string | null {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) ||
      event.currentTarget.querySelector(":invalid") !== field) return null;
  const labels: Record<string, string> = {
    name: "nome", plate: "matrícula", imei: "IMEI", displayName: "nome",
    email: "email", organizationId: "organização", password: "senha inicial",
    passwordConfirmation: "confirmação da senha", deviceId: "veículo",
    speedLimit: "limite de velocidade", role: "papel", disabled: "estado",
    blockedUntil: "data e hora de expiração", reason: "motivo",
  };
  const label = labels[field.name] || "campo";
  if (field.validity.valueMissing) return `Preencha ${label}.`;
  if (field.validity.tooShort && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
    return `${label} deve ter pelo menos ${field.minLength} caracteres.`;
  }
  if (field.validity.typeMismatch) return `Introduza um valor válido para ${label}.`;
  if (field.validity.rangeUnderflow || field.validity.rangeOverflow || field.validity.stepMismatch) {
    return `Introduza um valor válido para ${label}.`;
  }
  return `Verifique ${label}.`;
}

function formatReportDateTime(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString("pt-MZ")
    : "—";
}

function formatMaputoTime(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Intl.DateTimeFormat("pt-MZ", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Africa/Maputo",
      }).format(timestamp)
    : "—";
}

function getMaputoDayRange(now = new Date()) {
  const offsetMs = 2 * 60 * 60 * 1000;
  const maputoNow = new Date(now.getTime() + offsetMs);
  const startUtc = Date.UTC(
    maputoNow.getUTCFullYear(),
    maputoNow.getUTCMonth(),
    maputoNow.getUTCDate(),
  ) - offsetMs;
  return {
    from: new Date(startUtc).toISOString(),
    to: now.toISOString(),
  };
}

type Position = {
  id: number;
  deviceId: number;
  fixTime: string;
  deviceTime?: string | null;
  latitude: number;
  longitude: number;
  speed: number;
  course: number;
  address?: string | null;
  attributes?: Record<string, unknown>;
};

type TripStop = {
  startTime: string;
  endTime: string;
  duration?: number;
  positionId?: number;
};

type FleetAlert = {
  event_id: number;
  device_id: number;
  type: string;
  event_time: string;
  status: "open" | "acknowledged" | "resolved";
  notes?: string | null;
  attributes?: Record<string, unknown>;
};

type DashboardSection =
  | "overview"
  | "map"
  | "vehicles"
  | "trips"
  | "alerts"
  | "users"
  | "geofences"
  | "audit"
  | "settings";

type DashboardVehicleState = "moving" | "parked" | "idle" | "offline";
type AlertStatusFilter = FleetAlert["status"] | "all";

type DashboardMiniLinkOptions = {
  section: DashboardSection;
  state?: DashboardVehicleState;
  groupId?: string;
  incomplete?: boolean;
  status?: FleetAlert["status"];
  category?: OverviewAlertCategory;
  period?: "today";
};

function buildDashboardMiniLink(options: DashboardMiniLinkOptions) {
  const params = new URLSearchParams({ section: options.section });
  if (
    options.state &&
    (options.section === "map" || options.section === "vehicles")
  ) {
    params.set("state", options.state);
  }
  if (
    (options.section === "map" || options.section === "alerts") &&
    options.groupId
  ) {
    params.set("group", options.groupId);
  }
  if (options.section === "vehicles" && options.incomplete) {
    params.set("incomplete", "true");
  }
  if (options.section === "alerts") {
    if (options.status) params.set("status", options.status);
    if (options.category) params.set("category", options.category);
  }
  if (options.section === "trips" && options.period === "today") {
    params.set("period", "today");
  }
  return `/?${params.toString()}`;
}

function replaceDashboardLocation(options: DashboardMiniLinkOptions) {
  window.history.replaceState(
    window.history.state,
    "",
    buildDashboardMiniLink(options),
  );
}

function pushDashboardLocation(options: DashboardMiniLinkOptions) {
  window.history.pushState(
    window.history.state,
    "",
    buildDashboardMiniLink(options),
  );
}

function getDashboardSection(value: string | null): DashboardSection | null {
  switch (value) {
    case "overview":
    case "map":
    case "vehicles":
    case "trips":
    case "alerts":
    case "users":
    case "geofences":
    case "audit":
    case "settings":
      return value;
    default:
      return null;
  }
}

function isDashboardVehicleState(
  value: string | null,
): value is DashboardVehicleState {
  return value === "moving" ||
    value === "parked" ||
    value === "idle" ||
    value === "offline";
}

function isAlertStatusFilter(value: string | null): value is AlertStatusFilter {
  return value === "all" ||
    value === "open" ||
    value === "acknowledged" ||
    value === "resolved";
}

function isOverviewAlertCategory(
  value: string | null,
): value is OverviewAlertCategory {
  return value === "overspeed" ||
    value === "ignition" ||
    value === "batteryOrOffline" ||
    value === "geofence";
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(value);
}

type VehicleActionMenuState = {
  deviceId: number;
  top: number;
  left: number;
};

type ConfirmationRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
};

type RemoteCommandRequest = {
  type: "engineStop" | "engineResume";
  deviceId: number;
};

type FleetUser = {
  id: string;
  email?: string;
  displayName: string | null;
  role: string;
  disabled: boolean;
  status?: "active" | "disabled" | "deleted";
  blockedUntil?: string | null;
  deletedAt?: string | null;
  deletionReason?: string | null;
  deletionRequestPending?: boolean;
  createdAt: string;
  deviceIds: number[];
  organizationId?: string | null;
  preset?: string | null;
  permissions?: string[];
  sensitivePermissions?: string[];
  playbackMaxDays?: number;
};

type UserLifecycleStatus = "active" | "disabled" | "deleted";
type UserLifecycleAction = "block" | "delete" | "restore";
type DeletionRequest = {
  id: string;
  requested_by: string;
  target_user_id: string;
  reason: string;
  status: "pending";
};

function isDeletionRequest(value: unknown): value is DeletionRequest {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.requested_by === "string" &&
    typeof record.target_user_id === "string" && typeof record.reason === "string" &&
    record.status === "pending";
}

function userLifecycleStatus(user: FleetUser): UserLifecycleStatus {
  return user.status || (user.deletedAt ? "deleted" : user.disabled ? "disabled" : "active");
}

const userPermissionOptions = [
  ["map.view", "Ver mapa e posições"],
  ["vehicles.view", "Ver veículos"],
  ["vehicles.create", "Criar veículos"],
  ["vehicles.edit", "Editar veículos"],
  ["vehicles.export", "Exportar veículos"],
  ["playback.view", "Ver reprodução histórica"],
  ["trips.view", "Ver viagens e paragens"],
  ["trips.export", "Exportar viagens"],
  ["alerts.view", "Ver alertas"],
  ["alerts.acknowledge", "Reconhecer e resolver alertas"],
  ["alerts.export", "Exportar alertas"],
  ["reports.view", "Ver relatórios"],
  ["reports.export", "Exportar relatórios"],
  ["geofences.view", "Ver geocercas"],
  ["geofences.create", "Criar geocercas"],
  ["geofences.edit", "Editar geocercas"],
  ["geofences.delete", "Eliminar geocercas"],
  ["groups.view", "Ver grupos"],
  ["groups.create", "Criar grupos"],
  ["groups.edit", "Editar grupos"],
  ["groups.manage", "Gerir grupos e atribuições"],
  ["users.manage", "Gerir utilizadores"],
  ["audit.view", "Ver auditoria"],
  ["engine.remote_command", "Enviar comandos remotos"],
] as const;

const sensitivePermissionOptions = [
  ["sensitive.imei", "Ver IMEI"],
  ["sensitive.sim", "Ver telefone do SIM"],
  ["sensitive.chassis", "Ver chassis"],
  ["sensitive.technical", "Ver dados técnicos"],
  ["sensitive.export", "Exportar dados sensíveis"],
] as const;

type Organization = {
  id: string;
  parent_id: string | null;
  name: string;
  kind: "platform" | "owner" | "customer" | "individual";
  status: "active" | "suspended";
  contact_name?: string | null;
  email?: string | null;
  phone?: string | null;
  nuit?: string | null;
  planId?: string | null;
  planCode?: string | null;
};

type Plan = {
  id: string;
  code: string;
  name: string;
  status: "active" | "inactive";
  modules: string[];
  limits: Record<string, unknown>;
};

type VehicleGroup = {
  id: string;
  organization_id: string;
  name: string;
  description?: string | null;
  vehicle_group_members?: Array<{ traccar_device_id: number }>;
};

type VehicleGroupEditorState = {
  id: string;
  name: string;
  description: string;
  deviceIds: number[];
  saving: boolean;
  error: string;
};

function getVehicleDisplayState(
  position: Position | undefined,
  device?: Device,
): VehicleDisplayState {
  const state = getVehicleState(position, undefined, undefined, device);
  if (state === "stale") return "stale";
  if (state === "gps-invalid" || state === "unknown") return "unknown";
  return state;
}

function getVehicleDisplayStateLabel(state: VehicleDisplayState): string {
  switch (state) {
    case "moving":
      return "Em movimento";
    case "parked":
      return "Parado";
    case "idle":
      return "Ocioso";
    case "offline":
      return "Offline";
    case "stale":
      return "Desatualizado";
    default:
      return "Estado desconhecido";
  }
}

function getVehicleStateIcon(
  state: VehicleDisplayState | "all",
  size = 14,
) {
  if (state === "moving") return <Activity size={size} aria-hidden="true" />;
  if (state === "parked") return <CircleGauge size={size} aria-hidden="true" />;
  if (state === "idle") return <Clock3 size={size} aria-hidden="true" />;
  if (state === "all") return <Info size={size} aria-hidden="true" />;
  return <WifiOff size={size} aria-hidden="true" />;
}

type Geofence = {
  id: number;
  name: string;
  description?: string;
  area: string;
};

type AuditEntry = {
  id: number;
  action: string;
  entity_type: string;
  entity_id: string | null;
  user_id: string | null;
  actor_display_name: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

type AuditResponse = {
  entries: AuditEntry[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

const auditActionLabels: Record<string, string> = {
  alert_acknowledged: "Alerta reconhecido",
  alert_resolved: "Alerta resolvido",
  geofence_created: "Geocerca criada",
  geofence_deleted: "Geocerca eliminada",
  organization_created: "Organização criada",
  organization_plan_assigned: "Plano atribuído à organização",
  organization_plan_updated: "Plano da organização alterado",
  organization_updated: "Organização atualizada",
  plan_updated: "Plano atualizado",
  remote_engine_resume: "Motor retomado remotamente",
  remote_engine_stop: "Pedido de bloqueio remoto do motor",
  user_created: "Utilizador criado",
  user_password_recovery_sent: "Recuperação de password enviada",
  user_password_updated: "Password do utilizador alterada",
  user_permissions_updated: "Permissões do utilizador atualizadas",
  user_sessions_revoked: "Sessões do utilizador revogadas",
  user_updated: "Utilizador atualizado",
  vehicle_assigned: "Veículo atribuído a organização",
  vehicle_created: "Veículo criado",
  vehicle_deleted: "Veículo eliminado",
  vehicle_group_created: "Grupo de veículos criado",
  vehicle_group_devices_updated: "Veículos do grupo atualizados",
  vehicle_group_updated: "Grupo de veículos atualizado",
  vehicle_updated: "Veículo atualizado",
};

const auditEntityLabels: Record<string, string> = {
  alert: "Alerta",
  geofence: "Geocerca",
  group: "Grupo de veículos",
  organization: "Organização",
  plan: "Plano",
  user: "Utilizador",
  vehicle: "Veículo",
};

function getAuditActionLabel(action: string): string {
  return auditActionLabels[action] || action
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function getAuditEntityLabel(entityType: string): string {
  return auditEntityLabels[entityType] || entityType;
}

const alertTypeLabels = new Map([
  ["overspeed", "Excesso de velocidade"],
  ["deviceOverspeed", "Excesso de velocidade"],
  ["ignitionOn", "Ignição ligada"],
  ["ignitionOff", "Ignição desligada"],
  ["deviceOffline", "Dispositivo desconectado"],
  ["deviceOnline", "Dispositivo conectado"],
  ["geofenceEnter", "Entrada na geocerca"],
  ["geofenceExit", "Saída da geocerca"],
  ["alarm", "Alarme"],
]);

function createLiveRefreshQueue(
  load: () => Promise<number[] | null>,
  onUnconfirmed: () => void,
) {
  const pending = new Map<number, number>();
  let running = false;
  let queued = false;
  let stopped = false;
  let timer: number | undefined;

  const schedule = (delay: number) => {
    if (stopped || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void run();
    }, delay);
  };
  const run = async () => {
    if (stopped) return;
    if (running) {
      queued = true;
      return;
    }
    running = true;
    const requested = Array.from(pending.keys());
    const found = await load();
    running = false;
    if (stopped) return;
    let unconfirmed = false;
    for (const id of requested) {
      const attempts = pending.get(id);
      if (attempts === undefined) continue;
      if (found === null || found.includes(id)) pending.delete(id);
      else if (attempts >= 4) {
        pending.delete(id);
        unconfirmed = true;
      } else pending.set(id, attempts + 1);
    }
    if (unconfirmed) onUnconfirmed();
    if (queued) {
      queued = false;
      schedule(0);
    } else if (pending.size) {
      schedule(1500);
    }
  };
  return {
    refresh: () => void run(),
    notify: (events: unknown[]) => {
      for (const event of events) {
        if (!event || typeof event !== "object") continue;
        const id: unknown = Reflect.get(event, "id");
        if (typeof id === "number" && Number.isSafeInteger(id) && id > 0 && !pending.has(id)) {
          pending.set(id, 0);
        }
      }
      if (running) queued = true;
      else schedule(250);
    },
    stop: () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    },
  };
}

type NotificationEntry = {
  id: number;
  event_id: number | null;
  device_id: number;
  type: string;
  title: string;
  message: string;
  status: "unread" | "read";
  event_time: string;
  created_at: string;
};

type NotificationChannelConfig = {
  inApp: boolean;
  browser: boolean;
  email: boolean;
  whatsapp: boolean;
};

type PlatformCheckStatus =
  | "idle"
  | "checking"
  | "available"
  | "unavailable"
  | "unconfigured";

type PlatformHealth = {
  status: "ok" | "degraded";
  checks: {
    traccar: "ok" | "failed" | "not_configured";
    database: "ok" | "failed" | "not_configured";
  };
};

function isNotificationChannelConfig(value: unknown): value is NotificationChannelConfig {
  if (!value || typeof value !== "object") return false;
  const channels = value as Record<string, unknown>;
  return typeof channels.inApp === "boolean" &&
    typeof channels.browser === "boolean" &&
    typeof channels.email === "boolean" &&
    typeof channels.whatsapp === "boolean";
}

function isOwnProfile(value: unknown): value is Profile {
  if (!value || typeof value !== "object") return false;
  const profile = value as Record<string, unknown>;
  return typeof profile.id === "string" &&
    typeof profile.emailVerificationRequired === "boolean" &&
    ["displayName", "email", "contact", "whatsapp"].every(
      (key) => profile[key] === null || typeof profile[key] === "string",
    ) &&
    ["userId", "role", "organizationId", "organizationName"].every(
      (key) => profile[key] === undefined || profile[key] === null || typeof profile[key] === "string",
    );
}

function matchesSearchTerm(term: string, values: Array<string | null | undefined>) {
  return !term || values.some((value) => value?.toLowerCase().includes(term));
}

function SearchEmptyMessage({ term }: { term: string }) {
  return (
    <p className="search-empty-message" role="status">
      Nenhum resultado encontrado para “{term}”.
    </p>
  );
}

function getPlatformStatusLabel(status: PlatformCheckStatus) {
  switch (status) {
    case "checking":
      return "A verificar";
    case "available":
      return "Ok";
    case "unavailable":
      return "Falhou";
    case "unconfigured":
      return "Não configurado";
    default:
      return "Não verificado";
  }
}

function isPlatformHealth(value: unknown): value is PlatformHealth {
  if (!value || typeof value !== "object") return false;
  const health = value as Record<string, unknown>;
  const checks = health.checks;
  if (!checks || typeof checks !== "object") return false;
  const statuses = ["ok", "failed", "not_configured"];
  const result = checks as Record<string, unknown>;
  return (health.status === "ok" || health.status === "degraded") &&
    statuses.includes(String(result.traccar)) &&
    statuses.includes(String(result.database));
}

function getAuditDetailsSummary(details: Record<string, unknown>): string {
  const labels: Record<string, string> = {
    confirmed: "Confirmado",
    fields: "Campos alterados",
    notes: "Observação",
    reason: "Motivo",
    result: "Resultado",
    status: "Estado",
    plate: "Matrícula",
  };
  const fieldLabels: Record<string, string> = {
    brand: "Marca",
    color: "Cor",
    deviceIds: "Veículos atribuídos",
    model: "Modelo",
    name: "Nome",
    ownerName: "Proprietário",
    plate: "Matrícula",
    registrationStatus: "Estado de registo",
    vehicleType: "Tipo de veículo",
    year: "Ano",
  };
  const readableValues = Object.entries(details)
    .filter(([key]) => Object.prototype.hasOwnProperty.call(labels, key))
    .map(([key, value]) => {
      const label = labels[key];
      if (typeof value === "boolean") return `${label}: ${value ? "sim" : "não"}`;
      if (Array.isArray(value)) {
        return `${label}: ${value.map((field) =>
          fieldLabels[String(field)] || "Dados actualizados",
        ).join(", ")}`;
      }
      if (typeof value === "string" && value.trim()) {
        const statusLabels: Record<string, string> = {
          acknowledged: "Reconhecido",
          active: "Activo",
          accepted_by_traccar: "Aceite pelo Traccar",
          failed: "Falhou",
          open: "Aberto",
          rejected: "Rejeitado pelas regras de segurança",
          resolved: "Resolvido",
        };
        return `${label}: ${statusLabels[value] || value}`;
      }
      return null;
    })
    .filter((value): value is string => value !== null);
  return readableValues.join(" · ") || "Detalhes da ação registados.";
}

function formatRelativeTime(dateText?: string) {
  if (!dateText) return "Sem dados recentes";

  const timestamp = new Date(dateText).getTime();
  if (!Number.isFinite(timestamp)) return "Sem dados recentes";

  const elapsedMinutes = Math.floor((Date.now() - timestamp) / 60000);
  if (elapsedMinutes < 0) return "Data futura";
  if (elapsedMinutes < 1) return "Agora";
  if (elapsedMinutes < 60) return `Há ${elapsedMinutes} min`;

  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `Há ${elapsedHours} h`;

  const elapsedDays = Math.floor(elapsedHours / 24);
  return `Há ${elapsedDays} d`;
}

async function apiFailureMessage(response: Response, fallback: string) {
  try {
    const payload = await response.json() as {
      error?: unknown;
      message?: unknown;
      fieldErrors?: unknown;
    };
    if (typeof payload.error === "string" && payload.error.trim()) {
      return payload.error;
    }
    if (typeof payload.message === "string" && payload.message.trim()) {
      return payload.message;
    }
    if (payload.fieldErrors && typeof payload.fieldErrors === "object") {
      for (const [field, messages] of Object.entries(payload.fieldErrors)) {
        if (Array.isArray(messages)) {
          const firstMessage = messages.find((message) => typeof message === "string");
          if (typeof firstMessage === "string") {
            return `${field}: ${firstMessage} (HTTP ${response.status}).`;
          }
        }
      }
    }
  } catch {
    // Keep the user-facing fallback for empty or non-JSON API responses.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

export default function Dashboard() {
  const supabase = useMemo(() => browserSupabase(), []);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoverySent, setRecoverySent] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const speedLimitMutationsRef = useRef(new Map<number, number>());
  const [deletedVehicles, setDeletedVehicles] = useState<Device[]>([]);
  const [showDeletedVehicles, setShowDeletedVehicles] = useState(false);
  const [positions, setPositions] = useState<Position[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<number>();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [vehicleStateFilter, setVehicleStateFilter] = useState<
    "all" | "moving" | "parked" | "idle" | "offline"
  >("all");
  const [mapSearch, setMapSearch] = useState("");
  const [mapGroupFilter, setMapGroupFilter] = useState("all");
  const [expandedMapDeviceId, setExpandedMapDeviceId] = useState<number | null>(null);
  const [mapFocusRequest, setMapFocusRequest] = useState(0);
  const mapVehicleCardRefs = useRef(new Map<number, HTMLButtonElement>());
  const [vehicleListStateFilter, setVehicleListStateFilter] = useState<
    "all" | "moving" | "parked" | "idle" | "offline"
  >("all");
  const [vehicleListGroupFilter, setVehicleListGroupFilter] = useState("all");
  const [vehicleIncompleteOnly, setVehicleIncompleteOnly] = useState(false);
  const [dataWarning, setDataWarning] = useState("");
  const [dataRefreshing, setDataRefreshing] = useState(false);
  const [dataRefreshVersion, setDataRefreshVersion] = useState(0);
  const [lastDataUpdatedAt, setLastDataUpdatedAt] = useState<number | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
  const [remoteCommandRequest, setRemoteCommandRequest] =
    useState<RemoteCommandRequest | null>(null);
  const [remoteCommandReason, setRemoteCommandReason] = useState("");
  const [remoteCommandSaving, setRemoteCommandSaving] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    kind: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const actionFeedbackRef = useRef<HTMLDivElement>(null);
  const [activeSection, setActiveSection] = useState<DashboardSection>("overview");
  const [accessRole, setAccessRole] = useState<string>("Carregando");
  const [accessRoleCode, setAccessRoleCode] = useState<string>("");
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [accessDeviceIds, setAccessDeviceIds] = useState<number[]>([]);
  const [effectivePermissions, setEffectivePermissions] = useState<string[]>([]);
  const [planCode, setPlanCode] = useState<string | null>(null);
  const [accessBlockedReason, setAccessBlockedReason] = useState<string | null>(null);
  const [planOptions, setPlanOptions] = useState<Plan[]>([]);
  const [planOptionsLoading, setPlanOptionsLoading] = useState(false);
  const [planOptionsError, setPlanOptionsError] = useState("");
  const [planOptionsRefreshVersion, setPlanOptionsRefreshVersion] = useState(0);
  const activePlanOptions = useMemo(
    () => planOptions.filter((plan) => plan.status === "active"),
    [planOptions],
  );
  const [playbackMaxDays, setPlaybackMaxDays] = useState(0);
  const [tripPeriod, setTripPeriod] = useState<
    "today" | "week" | "month" | "custom"
  >("today");
  const [trips, setTrips] = useState<TripReport[]>([]);
  const [tripDeviceIds, setTripDeviceIds] = useState<number[] | null>(null);
  const [tripPickerOpen, setTripPickerOpen] = useState(false);
  const [tripSelectionLimitWarning, setTripSelectionLimitWarning] = useState(false);
  const tripPickerRef = useRef<HTMLDetailsElement>(null);
  const tripExportRef = useRef<HTMLDetailsElement>(null);
  const [tripSummaryOpen, setTripSummaryOpen] = useState(false);
  const tripSummaryTriggerRef = useRef<HTMLButtonElement>(null);
  const tripSummaryContentRef = useRef<HTMLDivElement>(null);
  const [tripStopDurations, setTripStopDurations] = useState<Record<number, number | null>>({});
  const selectedTripDeviceIds = useMemo(() => {
    const visibleIds = new Set(devices.map((device) => device.id));
    return tripDeviceIds === null ? [...visibleIds] : tripDeviceIds.filter((id) => visibleIds.has(id));
  }, [devices, tripDeviceIds]);
  const selectedTripDeviceSet = useMemo(() => new Set(selectedTripDeviceIds), [selectedTripDeviceIds]);
  const tripVisibleDeviceIdsSignature = devices.map((device) => device.id).join(",");
  const [tripFailedIds, setTripFailedIds] = useState<number[]>([]);
  const [tripReportDeviceIds, setTripReportDeviceIds] = useState<number[]>([]);
  const tripReportRequestRef = useRef(0);
  const [overviewTrips, setOverviewTrips] = useState<TripReport[]>([]);
  const [overviewTripsLoading, setOverviewTripsLoading] = useState(false);
  const [overviewTripsError, setOverviewTripsError] = useState("");
  const [selectedTrip, setSelectedTrip] = useState<TripReport | null>(null);
  const [tripRoute, setTripRoute] = useState<PlaybackPoint[]>([]);
  const [tripPlaybackIndex, setTripPlaybackIndex] = useState(0);
  const [tripPlaybackPlaying, setTripPlaybackPlaying] = useState(false);
  const [tripPlaybackSpeed, setTripPlaybackSpeed] = useState(1);
  const [tripStops, setTripStops] = useState<TripStop[]>([]);
  const [tripsLoading, setTripsLoading] = useState(false);
  const [tripsLoadError, setTripsLoadError] = useState("");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [alerts, setAlerts] = useState<FleetAlert[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsLoadError, setAlertsLoadError] = useState("");
  const [alertsRefreshVersion, setAlertsRefreshVersion] = useState(0);
  const alertLiveRefreshRef = useRef<((events: unknown[]) => void) | null>(null);
  const alertMutationRef = useRef(0);
  const [alertStatusFilter, setAlertStatusFilter] =
    useState<AlertStatusFilter>("all");
  const [alertCategoryFilter, setAlertCategoryFilter] =
    useState<OverviewAlertCategory | "all">("all");
  const [alertGroupFilterId, setAlertGroupFilterId] = useState("all");
  const [alertWorkspaceTab, setAlertWorkspaceTab] =
    useState<"events" | "rules">("events");
  const [speedRuleFormOpen, setSpeedRuleFormOpen] = useState(false);
  const [speedRuleDeviceId, setSpeedRuleDeviceId] = useState("");
  const [speedRuleValue, setSpeedRuleValue] = useState("");
  const [speedRuleSaving, setSpeedRuleSaving] = useState(false);
  const [speedRuleFeedback, setSpeedRuleFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);
  const [fleetUsers, setFleetUsers] = useState<FleetUser[]>([]);
  const [overviewUserId, setOverviewUserId] = useState<string | null>(null);
  const overviewUserTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersLoadError, setUsersLoadError] = useState("");
  const [usersRefreshVersion, setUsersRefreshVersion] = useState(0);
  const [userStatusTab, setUserStatusTab] = useState<UserLifecycleStatus>("active");
  const [lifecycleAction, setLifecycleAction] = useState<{ action: UserLifecycleAction; user: FleetUser } | null>(null);
  const [lifecycleDuration, setLifecycleDuration] = useState<"temporary" | "indefinite">("indefinite");
  const [lifecycleError, setLifecycleError] = useState("");
  const [lifecycleSaving, setLifecycleSaving] = useState(false);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationStatusTab, setOrganizationStatusTab] = useState<"active" | "suspended">("active");
  const [organizationsLoadError, setOrganizationsLoadError] = useState("");
  const [organizationRefreshVersion, setOrganizationRefreshVersion] = useState(0);
  const [organizationStatusSavingId, setOrganizationStatusSavingId] = useState<string | null>(null);
  const [usersActiveTab, setUsersActiveTab] = useState<"users" | "organizations">("users");
  useEffect(() => {
    if (activeSection !== "users" ||
        (accessRoleCode !== "developer" && accessRoleCode !== "owner") ||
        !effectivePermissions.includes("users.manage") || accessBlockedReason) {
      setOverviewUserId(null);
    }
  }, [activeSection, accessRoleCode, effectivePermissions, accessBlockedReason]);
  const [vehicleGroups, setVehicleGroups] = useState<VehicleGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsLoadError, setGroupsLoadError] = useState("");
  const [groupsRefreshVersion, setGroupsRefreshVersion] = useState(0);
  const [groupCreateState, setGroupCreateState] = useState({
    organizationId: "",
    deviceIds: [] as number[],
    saving: false,
    error: "",
  });
  const [editingVehicleGroup, setEditingVehicleGroup] =
    useState<VehicleGroupEditorState | null>(null);
  const [overviewGroupFilterId, setOverviewGroupFilterId] = useState("all");
  const [vehicleTab, setVehicleTab] = useState<"vehicles" | "groups">("vehicles");
  const [vehicleProfileTab, setVehicleProfileTab] =
    useState<VehicleProfileTab>("summary");
  const [organizationCreateOpen, setOrganizationCreateOpen] = useState(false);
  const [organizationCreateSaving, setOrganizationCreateSaving] = useState(false);
  const [organizationCreateError, setOrganizationCreateError] = useState("");
  const [userCreateOpen, setUserCreateOpen] = useState(false);
  const [userCreateSaving, setUserCreateSaving] = useState(false);
  const [userCreateError, setUserCreateError] = useState("");
  const [userCreateDeviceIds, setUserCreateDeviceIds] = useState<number[]>([]);
  const [userCreateRole, setUserCreateRole] = useState("viewer");
  const [userCreateOrganizationId, setUserCreateOrganizationId] = useState("");
  const [userCreatePreset, setUserCreatePreset] = useState<{ scope: string; preset: RolePreset; permissions: string[] } | null>(null);
  const [userCreatePresetLoading, setUserCreatePresetLoading] = useState(false);
  const [userCreatePresetError, setUserCreatePresetError] = useState("");
  const [userCreatePresetRefresh, setUserCreatePresetRefresh] = useState(0);
  const [userCreatePartial, setUserCreatePartial] = useState("");
  const [rolePresetsOpen, setRolePresetsOpen] = useState(false);
  const [vehicleFormOpen, setVehicleFormOpen] = useState(false);
  const [vehicleFormSaving, setVehicleFormSaving] = useState(false);
  const [vehicleFormError, setVehicleFormError] = useState("");
  const [vehicleEditError, setVehicleEditError] = useState("");
  const [userEditError, setUserEditError] = useState("");
  const [userPermissionsError, setUserPermissionsError] = useState("");
  const [geofences, setGeofences] = useState<Geofence[]>([]);
  const [geofencesLoading, setGeofencesLoading] = useState(false);
  const [geofenceLoadError, setGeofenceLoadError] = useState("");
  const [geofenceFormError, setGeofenceFormError] = useState("");
  const [geofenceRefreshVersion, setGeofenceRefreshVersion] = useState(0);
  const [geofenceSelectedDeviceIds, setGeofenceSelectedDeviceIds] = useState<number[]>([]);
  const [geofenceDraftDeviceIds, setGeofenceDraftDeviceIds] = useState<number[]>([]);
  const [geofenceVehiclePickerOpen, setGeofenceVehiclePickerOpen] = useState(false);
  const [geofenceDraftMode, setGeofenceDraftMode] = useState<"circle" | "polygon">("circle");
  const [geofenceMapCenter, setGeofenceMapCenter] = useState<[number, number] | null>(null);
  const [geofenceDraftCenter, setGeofenceDraftCenter] = useState<[number, number] | null>(null);
  const [geofenceDraftPoints, setGeofenceDraftPoints] = useState<Array<[number, number]>>([]);
  const [geofenceDraftRadius, setGeofenceDraftRadius] = useState(500);
  const geofenceSelectionInitializedRef = useRef(false);
  const geofenceVehiclePickerRef = useRef<HTMLDivElement>(null);
  const geofenceVehiclePickerTriggerRef = useRef<HTMLButtonElement>(null);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditLoadError, setAuditLoadError] = useState("");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditFrom, setAuditFrom] = useState("");
  const [auditTo, setAuditTo] = useState("");
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditTotalPages, setAuditTotalPages] = useState(0);
  const [auditEntityFilter, setAuditEntityFilter] = useState<
    "all" | "alert" | "geofence" | "group" | "organization" | "plan" | "user" | "vehicle"
  >("all");
  const [auditRefreshVersion, setAuditRefreshVersion] = useState(0);
  const [notifications, setNotifications] = useState<NotificationEntry[]>([]);
  const [notificationsLoading, setNotificationsLoading] = useState(true);
  const [notificationsLoadError, setNotificationsLoadError] = useState("");
  const [notificationsRefreshVersion, setNotificationsRefreshVersion] = useState(0);
  const [deletionRequests, setDeletionRequests] = useState<DeletionRequest[]>([]);
  const [deletionRequestsError, setDeletionRequestsError] = useState("");
  const [deletionRequestsLoading, setDeletionRequestsLoading] = useState(false);
  const [deletionRequestsRefreshVersion, setDeletionRequestsRefreshVersion] = useState(0);
  const [reviewingRequestId, setReviewingRequestId] = useState<string | null>(null);
  const notificationLiveRefreshRef = useRef<((events: unknown[]) => void) | null>(null);
  const notificationMutationRef = useRef(0);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [platformApiStatus, setPlatformApiStatus] = useState<PlatformCheckStatus>("idle");
  const [platformApiMessage, setPlatformApiMessage] = useState("");
  const [platformChannelsStatus, setPlatformChannelsStatus] = useState<PlatformCheckStatus>("idle");
  const [platformChannelsMessage, setPlatformChannelsMessage] = useState("");
  const [platformChannels, setPlatformChannels] = useState<NotificationChannelConfig | null>(null);
  const [platformIntegrationHealth, setPlatformIntegrationHealth] = useState<{
    traccar: PlatformCheckStatus;
    database: PlatformCheckStatus;
  }>({ traccar: "idle", database: "idle" });
  const [platformSettingsRefreshVersion, setPlatformSettingsRefreshVersion] = useState(0);
  const [settingsProfile, setSettingsProfile] = useState<Profile | null>(null);
  const [settingsProfileLoading, setSettingsProfileLoading] = useState(false);
  const [settingsProfileError, setSettingsProfileError] = useState("");
  const [profileRefreshVersion, setProfileRefreshVersion] = useState(0);
  const notificationWrapRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeSidebarButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarTouchStartRef = useRef<number | null>(null);
  const confirmationResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const tripLoadRequestRef = useRef(0);
  const [notificationChannels, setNotificationChannels] = useState<NotificationChannelConfig | null>(null);
  const [notificationChannelsLoading, setNotificationChannelsLoading] = useState(true);
  const [browserNotificationPermission, setBrowserNotificationPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [editingUser, setEditingUser] = useState<FleetUser | null>(null);
  const [userEditTab, setUserEditTab] = useState<"user" | "permissions">("user");
  const [editingVehicle, setEditingVehicle] = useState<Device | null>(null);
  const [viewingVehicle, setViewingVehicle] = useState<Device | null>(null);
  const [vehicleActionMenu, setVehicleActionMenu] =
    useState<VehicleActionMenuState | null>(null);
  const vehicleActionMenuRef = useRef<HTMLDivElement>(null);
  const vehicleActionTriggerRefs = useRef(new Map<number, HTMLButtonElement>());
  const searchTerm = search.trim().toLowerCase();
  const tripReportSearchDeviceIds = useMemo(() => tripReportDeviceIds.filter((id) => {
    const device = devices.find((candidate) => candidate.id === id);
    return matchesSearchTerm(searchTerm, [device?.name, device?.plate]);
  }), [devices, searchTerm, tripReportDeviceIds]);
  const tripReportSearchDeviceIdSet = useMemo(
    () => new Set(tripReportSearchDeviceIds),
    [tripReportSearchDeviceIds],
  );
  const searchedTrips = useMemo(
    () => trips.filter((trip) => tripReportSearchDeviceIdSet.has(trip.deviceId)),
    [tripReportSearchDeviceIdSet, trips],
  );
  const searchedTripFailedIds = useMemo(
    () => tripFailedIds.filter((id) => tripReportSearchDeviceIdSet.has(id)),
    [tripFailedIds, tripReportSearchDeviceIdSet],
  );
  const tripSummary = useMemo(() => summarizeTripReports(searchedTrips), [searchedTrips]);
  const tripStopDuration = tripReportSearchDeviceIds.length > 0 &&
      tripReportSearchDeviceIds.every((id) =>
        !searchedTripFailedIds.includes(id) && typeof tripStopDurations[id] === "number",
      )
    ? tripReportSearchDeviceIds.reduce((total, id) => total + (tripStopDurations[id] || 0), 0)
    : null;
  useEffect(() => {
    if (
      activeSection !== "trips" ||
      !selectedTrip ||
      tripReportSearchDeviceIdSet.has(selectedTrip.deviceId)
    ) return;
    tripLoadRequestRef.current += 1;
    setSelectedTrip(null);
    setTripRoute([]);
    setTripStops([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
  }, [activeSection, selectedTrip, tripReportSearchDeviceIdSet]);
  const searchedOrganizations = useMemo(
    () => organizations.filter((organization) =>
      organization.status === organizationStatusTab &&
      matchesSearchTerm(searchTerm, [
        organization.name,
        organization.kind,
        organization.contact_name,
        organization.email,
        organization.phone,
        organization.nuit,
        organization.planCode,
      ]),
    ),
    [organizationStatusTab, organizations, searchTerm],
  );
  const searchedFleetUsers = useMemo(
    () => fleetUsers.filter((user) =>
      userLifecycleStatus(user) === userStatusTab &&
      matchesSearchTerm(searchTerm, [
        user.displayName,
        user.email,
        getRoleLabel(user.role),
        organizations.find((organization) => organization.id === user.organizationId)?.name,
      ]),
    ),
    [fleetUsers, organizations, searchTerm, userStatusTab],
  );
  const searchedVehicleGroups = useMemo(
    () => vehicleGroups.filter((group) => {
      const organizationName = organizations.find(
        (organization) => organization.id === group.organization_id,
      )?.name;
      const memberDevices = (group.vehicle_group_members || []).map((member) =>
        devices.find((device) => device.id === member.traccar_device_id),
      );
      return matchesSearchTerm(searchTerm, [
        group.name,
        group.description,
        organizationName,
        ...memberDevices.flatMap((device) => [device?.name, device?.plate]),
      ]);
    }),
    [devices, organizations, searchTerm, vehicleGroups],
  );

  useEffect(() => {
    if (!sidebarOpen) return;

    if (window.matchMedia("(max-width: 760px)").matches) {
      closeSidebarButtonRef.current?.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSidebarOpen(false);
      menuButtonRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [sidebarOpen]);

  useEffect(() => {
    if (!vehicleActionMenu) return;

    const focusFrame = window.requestAnimationFrame(() => {
      vehicleActionMenuRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
        ?.focus();
    });
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      const trigger = vehicleActionTriggerRefs.current.get(vehicleActionMenu.deviceId);
      if (
        vehicleActionMenuRef.current?.contains(target) ||
        trigger?.contains(target)
      ) return;
      setVehicleActionMenu(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setVehicleActionMenu(null);
      vehicleActionTriggerRefs.current.get(vehicleActionMenu.deviceId)?.focus();
    };
    const handleScroll = () => setVehicleActionMenu(null);

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [vehicleActionMenu]);

  const tripRouteCoordinates = useMemo(
    () => tripRoute.map((point) => [point.latitude, point.longitude] as [number, number]),
    [tripRoute],
  );
  const tripPlaybackPoint = tripRoute[tripPlaybackIndex];
  const tripVehicle = selectedTrip
    ? devices.find((device) => device.id === selectedTrip.deviceId)
    : undefined;
  const tripVehicleLabel = tripVehicle?.plate || tripVehicle?.name || "Veículo";
  const playbackMinDate = useMemo(() => {
    if (accessRoleCode === "developer") return "";
    const mozambiqueNow = new Date(Date.now() + 2 * 60 * 60 * 1000);
    mozambiqueNow.setUTCDate(
      mozambiqueNow.getUTCDate() - Math.max(0, playbackMaxDays - 1),
    );
    return mozambiqueNow.toISOString().slice(0, 10);
  }, [accessRoleCode, playbackMaxDays]);
  const todayDate = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "Africa/Maputo",
  }).format(new Date());
  const tripMonthPlaybackDays = new Date(
    Date.now() + 2 * 60 * 60 * 1000,
  ).getUTCDate();
  const unlimitedTripHistory = accessRoleCode === "developer";
  const maputoDateLabel = new Intl.DateTimeFormat("pt-MZ", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Africa/Maputo",
  }).format(new Date());
  const tripReportPeriodLabel = tripPeriod === "today"
    ? `Hoje (${todayDate})`
    : tripPeriod === "week"
      ? `Últimos 7 dias até ${todayDate}`
      : tripPeriod === "month"
        ? `Mês atual até ${todayDate}`
        : `${customFrom || "—"} a ${customTo || "—"}`;
  const positionsByDevice = useMemo(
    () => new Map(positions.map((position) => [position.deviceId, position])),
    [positions],
  );
  const selectedOverviewGroup = vehicleGroups.find(
    (group) => group.id === overviewGroupFilterId,
  );
  const canViewOverviewFleet = hasAccess("vehicles.view") || hasAccess("map.view");
  const canViewOverviewDevices = hasAccess("vehicles.view");
  const overviewDevices = useMemo(() => {
    if (overviewGroupFilterId === "all") return devices;
    if (!selectedOverviewGroup) return [];
    const groupDeviceIds = new Set(
      selectedOverviewGroup.vehicle_group_members?.map((member) => member.traccar_device_id) ?? [],
    );
    return devices.filter((device) => groupDeviceIds.has(device.id));
  }, [devices, overviewGroupFilterId, selectedOverviewGroup]);
  const overviewDeviceIds = useMemo(
    () => new Set(overviewDevices.map((device) => device.id)),
    [overviewDevices],
  );
  const overviewPositions = useMemo(() => {
    if (overviewGroupFilterId === "all") {
      return canViewOverviewDevices
        ? positions.filter((position) => overviewDeviceIds.has(position.deviceId))
        : positions;
    }
    const groupDeviceIds = new Set(
      selectedOverviewGroup?.vehicle_group_members?.map((member) => member.traccar_device_id) ?? [],
    );
    return positions.filter((position) =>
      groupDeviceIds.has(position.deviceId) &&
      (!canViewOverviewDevices || overviewDeviceIds.has(position.deviceId)),
    );
  }, [
    canViewOverviewDevices,
    overviewDeviceIds,
    overviewGroupFilterId,
    positions,
    selectedOverviewGroup,
  ]);
  const overviewDeviceById = useMemo(
    () => new Map(overviewDevices.map((device) => [device.id, device])),
    [overviewDevices],
  );
  const overviewScopeLabel = selectedOverviewGroup
    ? `Grupo: ${selectedOverviewGroup.name}`
    : overviewGroupFilterId === "all"
      ? "Toda a frota"
      : "Grupo seleccionado";
  const overviewDeviceIdsSignature = Array.from(
    canViewOverviewDevices
      ? new Set(overviewDevices.map((device) => device.id))
      : new Set(overviewPositions.map((position) => position.deviceId)),
  )
    .sort((left, right) => left - right)
    .join(",");
  const latestFleetPosition = useMemo(
    () => overviewPositions.reduce<Position | undefined>((latest, position) => {
      if (!Number.isFinite(Date.parse(position.fixTime))) return latest;
      if (!latest || Date.parse(position.fixTime) > Date.parse(latest.fixTime)) {
        return position;
      }
      return latest;
    }, undefined),
    [overviewPositions],
  );
  const overviewFleetCounts = useMemo(
    () => summarizeOverviewFleet(overviewDevices, overviewPositions),
    [overviewDevices, overviewPositions],
  );
  const overviewAttentionVehicles = useMemo(
    () => getOverviewAttentionVehicles(overviewDevices, overviewPositions),
    [overviewDevices, overviewPositions],
  );
  const overviewAlertCounts = useMemo(
    () => countOpenOverviewAlerts(overviewGroupFilterId === "all"
      ? alerts
      : alerts.filter((alert) =>
          selectedOverviewGroup?.vehicle_group_members?.some(
            (member) => member.traccar_device_id === alert.device_id,
          ) ?? false,
        )),
    [alerts, overviewGroupFilterId, selectedOverviewGroup],
  );
  const overviewTripSummary = useMemo(
    () => summarizeTripReports(overviewTrips),
    [overviewTrips],
  );
  const alertScopeAlerts = useMemo(
    () => alertGroupFilterId === "all"
      ? alerts
      : alerts.filter((alert) => vehicleGroups.some((group) =>
          group.id === alertGroupFilterId &&
          group.vehicle_group_members?.some(
            (member) => member.traccar_device_id === alert.device_id,
          ),
        )),
    [alertGroupFilterId, alerts, vehicleGroups],
  );
  const filteredAlerts = useMemo(
    () => alertScopeAlerts.filter((alert) =>
      (alertStatusFilter === "all" || alert.status === alertStatusFilter) &&
      (alertCategoryFilter === "all" ||
        getOverviewAlertCategory(alert) === alertCategoryFilter),
    ),
    [alertCategoryFilter, alertScopeAlerts, alertStatusFilter],
  );
  const recentOverviewTrips = useMemo(
    () => overviewTrips
      .filter((trip) => trip.valid)
      .slice()
      .sort((left, right) => Date.parse(right.endTime) - Date.parse(left.endTime))
      .slice(0, 4),
    [overviewTrips],
  );
  const overviewStatusSegments: Array<{
    label: string;
    count: number;
    color: string;
    state: DashboardVehicleState;
  }> = [
    { label: "Em movimento", count: overviewFleetCounts.moving, color: "var(--status-moving)", state: "moving" },
    { label: "Parado", count: overviewFleetCounts.parked, color: "var(--status-parked)", state: "parked" },
    { label: "Ocioso", count: overviewFleetCounts.idle, color: "var(--status-idle)", state: "idle" },
    { label: "Sem estado fiável", count: overviewFleetCounts.unavailable, color: "var(--status-unreliable)", state: "offline" },
  ];
  let donutProgress = 0;
  const overviewDonutGradient = overviewFleetCounts.total === 0
    || dataWarning
    ? "conic-gradient(#E4E4E7 0% 100%)"
    : `conic-gradient(${overviewStatusSegments.map((segment) => {
        const start = donutProgress;
        donutProgress += segment.count / overviewFleetCounts.total * 100;
        return `${segment.color} ${start}% ${donutProgress}%`;
      }).join(", ")})`;
  const filteredAuditEntries = useMemo(() => {
    const searchTerm = auditSearch.trim().toLowerCase();
    return auditEntries.filter((entry) => {
      if (!searchTerm) return true;
      return [
        getAuditActionLabel(entry.action),
        entry.action,
        getAuditEntityLabel(entry.entity_type),
        entry.entity_type,
        entry.actor_display_name || "",
        ...(accessRoleCode === "developer"
          ? [entry.entity_id || "", entry.user_id || ""]
          : []),
      ].some((value) => value.toLowerCase().includes(searchTerm));
    });
  }, [accessRoleCode, auditEntries, auditSearch]);
  const profileName = accessRole && ![
    "Carregando",
    "Não disponível",
    "Não provisionado",
  ].includes(accessRole)
    ? accessRole
    : "Utilizador";
  const profileRole = accessRoleCode
    ? getRoleLabel(accessRoleCode)
    : accessLoaded
      ? "Perfil não disponível"
      : "Carregando";

  useEffect(() => {
    if (!tripPlaybackPlaying || tripRoute.length < 2) return;
    if (tripPlaybackIndex >= tripRoute.length - 1) {
      setTripPlaybackPlaying(false);
      return;
    }

    const timer = window.setTimeout(
      () => setTripPlaybackIndex((index) => Math.min(index + 1, tripRoute.length - 1)),
      800 / tripPlaybackSpeed,
    );
    return () => window.clearTimeout(timer);
  }, [
    tripPlaybackIndex,
    tripPlaybackPlaying,
    tripPlaybackSpeed,
    tripRoute.length,
  ]);

  useEffect(() => {
    if (!actionFeedback) return;

    const timer = window.setTimeout(() => setActionFeedback(null), 5000);
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Node)) return;
      if (actionFeedbackRef.current?.contains(event.target)) return;
      setActionFeedback(null);
    };
    const dismissFromKeyboard = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      dismiss(event);
    };

    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismissFromKeyboard);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismissFromKeyboard);
    };
  }, [actionFeedback]);

  function showFeedback(kind: "success" | "error" | "info", message: string) {
    setActionFeedback({ kind, message });
  }

  function requestConfirmation(request: ConfirmationRequest) {
    return new Promise<boolean>((resolve) => {
      confirmationResolverRef.current = resolve;
      setConfirmation(request);
    });
  }

  function resolveConfirmation(confirmed: boolean) {
    const resolve = confirmationResolverRef.current;
    confirmationResolverRef.current = null;
    setConfirmation(null);
    resolve?.(confirmed);
  }

  function openVehicleCreateDrawer() {
    setVehicleFormError("");
    setVehicleFormOpen(true);
  }

  function openUserCreateDrawer() {
    setUserCreateError("");
    setUserCreatePartial("");
    setUserCreatePreset(null);
    setUserCreateDeviceIds([]);
    setUserCreateRole("viewer");
    setUserCreateOrganizationId("");
    setUserCreateOpen(true);
  }

  function hasAccess(permission: string) {
    return accessRoleCode === "developer" ||
      effectivePermissions.includes(permission);
  }

  function canManageUserLifecycle(user: FleetUser) {
    if (!sessionUserId || user.id === sessionUserId || accessBlockedReason || !hasAccess("users.manage")) return false;
    if (accessRoleCode === "developer") return true;
    if (user.role === "developer") return false;
    if (accessRoleCode === "owner") return true;
    const rank: Record<string, number> = { manager: 2, dispatcher: 1, viewer: 0 };
    return accessRoleCode in rank && user.role in rank && rank[accessRoleCode] > rank[user.role];
  }

  function canManageVehicleSpeedRules() {
    return (
      (accessRoleCode === "developer" || accessRoleCode === "owner") &&
      hasAccess("vehicles.edit")
    );
  }

  function canOpenSection(section: DashboardSection) {
    if (section === "overview") {
      return [
        "map.view",
        "vehicles.view",
        "alerts.view",
      ].some(hasAccess);
    }
    if (section === "settings") return accessRoleCode === "developer";

    const sectionPermissions: Record<Exclude<DashboardSection, "overview" | "settings">, string> = {
      map: "map.view",
      vehicles: "vehicles.view",
      trips: "trips.view",
      alerts: "alerts.view",
      users: "users.manage",
      geofences: "geofences.view",
      audit: "audit.view",
    };
    return hasAccess(sectionPermissions[section]);
  }

  function closeSidebar() {
    setSidebarOpen(false);
    if (window.matchMedia("(max-width: 760px)").matches) {
      menuButtonRef.current?.focus();
    }
  }

  function navigateToSection(section: typeof activeSection) {
    if (!canOpenSection(section)) return;
    setOverviewUserId(null);
    setViewingVehicle(null);
    setActiveSection(section);
    const options: DashboardMiniLinkOptions = { section };
    if (section === "map") {
      const groupId = activeSection === "overview"
        ? overviewGroupFilterId
        : mapGroupFilter;
      if (vehicleStateFilter !== "all") options.state = vehicleStateFilter;
      if (
        groupId !== "all" &&
        hasAccess("groups.view")
      ) {
        options.groupId = groupId;
        if (activeSection === "overview") setMapGroupFilter(groupId);
      }
    } else if (section === "alerts") {
      const groupId = activeSection === "overview"
        ? overviewGroupFilterId
        : activeSection === "map"
          ? mapGroupFilter
          : alertGroupFilterId;
      if (groupId !== "all" && hasAccess("groups.view")) {
        options.groupId = groupId;
        setAlertGroupFilterId(groupId);
      } else {
        setAlertGroupFilterId("all");
      }
    } else if (section === "trips" && tripPeriod === "today") {
      options.period = "today";
    }
    replaceDashboardLocation(options);
    closeSidebar();
  }

  function openDashboardMiniLink(options: DashboardMiniLinkOptions) {
    if (!canOpenSection(options.section)) return;
    setViewingVehicle(null);
    setActiveSection(options.section);
    if (options.section === "map") {
      setVehicleStateFilter(options.state || "all");
      setMapGroupFilter(
        options.groupId && hasAccess("groups.view") ? options.groupId : "all",
      );
    } else if (options.section === "vehicles") {
      setVehicleListStateFilter(options.state || "all");
      setVehicleIncompleteOnly(options.incomplete === true);
      setShowDeletedVehicles(false);
      setVehicleTab("vehicles");
      setVehicleListGroupFilter("all");
      if (options.incomplete) setSearch("");
    } else if (options.section === "alerts") {
      setAlertStatusFilter(options.status || "all");
      setAlertCategoryFilter(options.category || "all");
      setAlertGroupFilterId(
        options.groupId && hasAccess("groups.view") ? options.groupId : "all",
      );
      setAlertWorkspaceTab("events");
    } else if (options.section === "trips" && options.period === "today") {
      setTripPeriod("today");
    }
    pushDashboardLocation(options);
    closeSidebar();
  }

  function getDashboardMiniLinkProps(options: DashboardMiniLinkOptions) {
    return {
      href: buildDashboardMiniLink(options),
      onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        openDashboardMiniLink(options);
      },
    };
  }

  function openVehicleProfile(device: Device) {
    if (!hasAccess("vehicles.view")) return;
    setSelectedDeviceId(device.id);
    setVehicleProfileTab("summary");
    setViewingVehicle(device);
  }

  function toggleVehicleActionMenu(
    device: Device,
    trigger: HTMLButtonElement,
  ) {
    if (vehicleActionMenu?.deviceId === device.id) {
      setVehicleActionMenu(null);
      return;
    }

    const rect = trigger.getBoundingClientRect();
    const itemCount =
      (!device.deletedAt && hasAccess("engine.remote_command") ? 2 : 0) +
      (device.deletedAt && accessRoleCode === "developer" ? 1 : 0) +
      (!device.deletedAt && hasAccess("vehicles.edit") ? 1 : 0);
    const menuHeight = Math.max(50, itemCount * 39 + 10);
    const top = window.innerHeight - rect.bottom >= menuHeight + 8
      ? rect.bottom + 4
      : Math.max(8, rect.top - menuHeight - 4);
    const left = Math.max(8, Math.min(
      rect.right - 184,
      window.innerWidth - 192,
    ));

    setVehicleActionMenu({ deviceId: device.id, top, left });
  }

  function clearSessionData() {
    tripLoadRequestRef.current += 1;
    tripReportRequestRef.current += 1;
    setSettingsProfile(null);
    setSettingsProfileError("");
    setDevices([]);
    setPositions([]);
    setSelectedDeviceId(undefined);
    setVehicleStateFilter("all");
    setMapGroupFilter("all");
    setVehicleListStateFilter("all");
    setVehicleIncompleteOnly(false);
    setAccessRole("Não disponível");
    setAccessRoleCode("");
    setSessionUserId(null);
    setAccessLoaded(false);
    setAccessDeviceIds([]);
    setEffectivePermissions([]);
    setPlanCode(null);
    setAccessBlockedReason(null);
    setPlanOptions([]);
    setPlanOptionsLoading(false);
    setPlanOptionsError("");
    setOrganizations([]);
    setOrganizationStatusTab("active");
    setOrganizationsLoadError("");
    setVehicleGroups([]);
    setGroupsLoadError("");
    setGroupCreateState({
      organizationId: "",
      deviceIds: [],
      saving: false,
      error: "",
    });
    setEditingVehicleGroup(null);
    setOverviewGroupFilterId("all");
    setAlerts([]);
    setAlertsLoadError("");
    setAlertStatusFilter("all");
    setAlertCategoryFilter("all");
    setAlertGroupFilterId("all");
    setTrips([]);
    setTripDeviceIds(null);
    setTripPickerOpen(false);
    setTripReportDeviceIds([]);
    setTripFailedIds([]);
    setTripStopDurations({});
    setTripsLoading(false);
    setTripsLoadError("");
    setRolePresetsOpen(false);
    setOverviewTrips([]);
    setOverviewTripsError("");
    setSelectedTrip(null);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripPlaybackSpeed(1);
    setTripStops([]);
    setFleetUsers([]);
    setUsersLoadError("");
    setUsersActiveTab("users");
    setUserStatusTab("active");
    setGeofences([]);
    setGeofenceLoadError("");
    setGeofenceSelectedDeviceIds([]);
    setGeofenceDraftDeviceIds([]);
    setGeofenceVehiclePickerOpen(false);
    geofenceSelectionInitializedRef.current = false;
    setAuditEntries([]);
    setAuditLoadError("");
    setAuditTotal(0);
    setAuditTotalPages(0);
    setNotifications([]);
    setDeletionRequests([]);
    setDeletionRequestsError("");
    setLifecycleAction(null);
    setNotificationsLoading(true);
    setNotificationsLoadError("");
    setNotificationChannels(null);
    setNotificationChannelsLoading(true);
    setNotificationOpen(false);
    setAlertsLoadError("");
    setDataWarning("");
    setLastDataUpdatedAt(null);
    setActionFeedback(null);
  }

  useEffect(() => {
    if (activeSection !== "trips") {
      setTripDeviceIds(null);
      setTripPickerOpen(false);
    }
  }, [activeSection]);

  useEffect(() => {
    if (!tripPickerOpen) return;
    const closeOnOutside = (event: MouseEvent | TouchEvent) => {
      if (event.target instanceof Node && !tripPickerRef.current?.contains(event.target)) {
        setTripPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", closeOnOutside);
    document.addEventListener("touchstart", closeOnOutside);
    return () => {
      document.removeEventListener("mousedown", closeOnOutside);
      document.removeEventListener("touchstart", closeOnOutside);
    };
  }, [tripPickerOpen]);

  useEffect(() => {
    const closeOnOutside = (event: PointerEvent) => {
      const exportMenu = tripExportRef.current;
      if (exportMenu?.open && event.target instanceof Node && !exportMenu.contains(event.target)) {
        exportMenu.open = false;
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      const exportMenu = tripExportRef.current;
      if (event.key === "Escape" && exportMenu?.open) {
        event.preventDefault();
        exportMenu.open = false;
        exportMenu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  useEffect(() => {
    if (tripSummaryOpen) tripSummaryContentRef.current?.focus();
  }, [tripSummaryOpen]);

  useEffect(() => {
    if (activeSection !== "trips") {
      if (tripExportRef.current?.open) tripExportRef.current.open = false;
      setTripSummaryOpen(false);
    }
  }, [activeSection]);

  useEffect(() => {
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (notificationWrapRef.current &&
          !notificationWrapRef.current.contains(event.target)) {
        setNotificationOpen(false);
      }
      document.querySelectorAll<HTMLDetailsElement>(".info-tip[open]").forEach((tip) => {
        if (!tip.contains(event.target as Node)) tip.open = false;
      });
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (notificationWrapRef.current?.contains(document.activeElement)) {
        notificationWrapRef.current.querySelector<HTMLButtonElement>(".notification-button")?.focus();
      }
      setNotificationOpen(false);
      document.querySelectorAll<HTMLDetailsElement>(".info-tip[open]").forEach((tip) => {
        tip.open = false;
      });
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  useEffect(() => {
    if (!geofenceVehiclePickerOpen) return;

    const dismissPicker = () => {
      setGeofenceDraftDeviceIds(geofenceSelectedDeviceIds);
      setGeofenceVehiclePickerOpen(false);
    };
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!geofenceVehiclePickerRef.current?.contains(event.target)) {
        dismissPicker();
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      dismissPicker();
      geofenceVehiclePickerTriggerRef.current?.focus();
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [geofenceVehiclePickerOpen, geofenceSelectedDeviceIds]);

  useEffect(() => {
    if (!supabase) {
      setSessionReady(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => setSessionReady(Boolean(data.session)));
  }, [supabase]);

  useEffect(() => {
    setUserCreatePreset(null);
    setUserCreatePresetError("");
    setUserCreatePresetLoading(false);
    if (!userCreateOpen || !supabase || !sessionReady || userCreateRole === "owner" ||
        (accessRoleCode === "developer" && !userCreateOrganizationId)) return;
    const client = supabase;
    const controller = new AbortController();
    const scope = `${accessRoleCode}:${userCreateOrganizationId}:${userCreateRole}`;
    async function loadPreset() {
      setUserCreatePresetLoading(true);
      try {
        const { data } = await client.auth.getSession();
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!data.session?.access_token || !baseUrl) throw new Error("Sessão ou API indisponível.");
        const query = accessRoleCode === "developer"
          ? `?${new URLSearchParams({ organizationId: userCreateOrganizationId })}` : "";
        const response = await fetch(`${baseUrl}/api/access/role-presets${query}`, {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(await apiFailureMessage(response, "Não foi possível carregar o preset"));
        const preset = parseRolePresets(await response.json()).find((item) => item.role === userCreateRole);
        if (!preset) throw new Error("Preset do papel indisponível.");
        if (!controller.signal.aborted) setUserCreatePreset({ scope, preset, permissions: [...preset.permissions] });
      } catch (error) {
        if (!controller.signal.aborted) setUserCreatePresetError(
          error instanceof Error ? error.message : "Não foi possível carregar o preset.",
        );
      } finally {
        if (!controller.signal.aborted) setUserCreatePresetLoading(false);
      }
    }
    void loadPreset();
    return () => controller.abort();
  }, [accessRoleCode, sessionReady, supabase, userCreateOpen, userCreateOrganizationId, userCreateRole, userCreatePresetRefresh]);

  useEffect(() => {
    if (!supabase || !sessionReady) return;

    const loadAccess = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        setSessionUserId(data.session?.user.id || null);
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) return;

        const response = await fetch(`${baseUrl}/api/access/me`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!response.ok) {
          setAccessRole("Não provisionado");
          setAccessLoaded(true);
          return;
        }

        const access = (await response.json()) as {
          role: string;
          displayName: string | null;
          deviceIds?: number[];
          effectivePermissions?: string[];
          planCode?: string | null;
          playbackMaxDays?: number;
          accessBlockedReason?: string | null;
        };
        setAccessRole(access.displayName || access.role);
        setAccessRoleCode(access.role);
        setAccessDeviceIds(access.deviceIds || []);
        setEffectivePermissions(access.effectivePermissions || []);
        setPlanCode(access.planCode || null);
        setAccessBlockedReason(access.accessBlockedReason || null);
        setPlaybackMaxDays(access.playbackMaxDays || 0);
        setAccessLoaded(true);
      } catch {
        setAccessRole("Não disponível");
        setAccessLoaded(true);
      }
    };

    void loadAccess();
  }, [sessionReady, supabase]);

  useEffect(() => {
    if (!accessLoaded || accessBlockedReason) return;
    if (canOpenSection(activeSection)) return;
    const sections: DashboardSection[] = [
      "overview",
      "map",
      "vehicles",
      "trips",
      "alerts",
      "users",
      "geofences",
      "audit",
      "settings",
    ];
    const nextSection = sections.find(canOpenSection);
    if (nextSection) setActiveSection(nextSection);
  }, [
    accessLoaded,
    accessBlockedReason,
    accessRoleCode,
    activeSection,
    effectivePermissions,
  ]);

  useEffect(() => {
    if (!supabase || !sessionReady || accessRoleCode !== "developer") {
      setPlanOptions([]);
      setPlanOptionsError("");
      setPlanOptionsLoading(false);
      return;
    }
    if (activeSection !== "users") return;

    let active = true;
    const controller = new AbortController();
    const loadPlans = async () => {
      setPlanOptionsLoading(true);
      setPlanOptionsError("");
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          setPlanOptionsError("A sessão ou a configuração da API está indisponível.");
          return;
        }
        const response = await fetch(`${baseUrl}/api/plans`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (!response.ok) {
          setPlanOptions([]);
          setPlanOptionsError("Não foi possível carregar os planos. Verifique a ligação à plataforma e tente novamente.");
          return;
        }
        const plans: unknown = await response.json();
        if (!Array.isArray(plans)) {
          setPlanOptions([]);
          setPlanOptionsError("A API devolveu um formato de planos inesperado.");
          return;
        }
        setPlanOptions(plans as Plan[]);
      } catch {
        if (active && !controller.signal.aborted) {
          setPlanOptions([]);
          setPlanOptionsError("Não foi possível carregar os planos. Verifique a ligação à plataforma e tente novamente.");
        }
      } finally {
        if (active) setPlanOptionsLoading(false);
      }
    };

    void loadPlans();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    planOptionsRefreshVersion,
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    if (!supabase || !sessionReady || !accessLoaded) return;
    const canViewVehicles = hasAccess("vehicles.view");
    const canViewMap = hasAccess("map.view");
    if (!canViewVehicles && !canViewMap) {
      setDevices([]);
      setDeletedVehicles([]);
      setPositions([]);
      setSelectedDeviceId(undefined);
      setDataWarning("");
      setLastDataUpdatedAt(null);
      return;
    }

    const load = async () => {
      const speedLimitMutations = new Map(speedLimitMutationsRef.current);
      setDataRefreshing(true);
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) {
          setDataWarning("Sessão indisponível. Inicie sessão novamente.");
          return;
        }

        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!baseUrl) {
          setDataWarning("API não configurada.");
          return;
        }

        const headers = { Authorization: `Bearer ${token}` };
        const [deviceResponse, positionResponse] = await Promise.all([
          canViewVehicles
            ? fetch(
                `${baseUrl}/api/devices${
                  accessRoleCode === "developer" ? "?includeDeleted=true" : ""
                }`,
                { headers, cache: "no-store" },
              )
            : Promise.resolve(null),
          canViewMap
            ? fetch(`${baseUrl}/api/positions`, { headers, cache: "no-store" })
            : Promise.resolve(null),
        ]);

        if (
          (deviceResponse && !deviceResponse.ok) ||
          (positionResponse && !positionResponse.ok)
        ) {
          setDataWarning("Dados indisponíveis no momento.");
          return;
        }

        const allDeviceList = deviceResponse
          ? await deviceResponse.json() as Device[]
          : [];
        const deviceList = allDeviceList.filter((device) => !device.deletedAt);
        const positionList = positionResponse
          ? await positionResponse.json() as Position[]
          : [];
        setDeletedVehicles(
          accessRoleCode === "developer"
            ? allDeviceList.filter((device) => Boolean(device.deletedAt))
            : [],
        );
        setDevices((current) => deviceList.map((device) => {
          if (speedLimitMutations.get(device.id) === speedLimitMutationsRef.current.get(device.id)) {
            return device;
          }
          const previous = current.find((item) => item.id === device.id);
          return previous ? { ...device, speedLimitKmh: previous.speedLimitKmh } : device;
        }));
        const accessibleDeviceIds = new Set(deviceList.map((device) => device.id));
        const accessiblePositions = canViewVehicles
          ? positionList.filter((position) =>
              accessibleDeviceIds.has(position.deviceId),
            )
          : positionList;
        setPositions(
          canViewMap
            ? (current) => mergeLatestPositions(
                current.filter((position) =>
                  !canViewVehicles || accessibleDeviceIds.has(position.deviceId),
                ),
                accessiblePositions,
              )
            : [],
        );
        setDataWarning("");
        setLastDataUpdatedAt(Date.now());
        setSelectedDeviceId((current) =>
          canViewVehicles && deviceList.length
            ? deviceList.some((device) => device.id === current)
              ? current
              : deviceList[0].id
            : undefined,
        );
      } catch {
        setDataWarning("Falha temporária ao atualizar dados.");
      } finally {
        setDataRefreshing(false);
      }
    };

    void load();
    const interval = window.setInterval(load, 10000);
    return () => window.clearInterval(interval);
  }, [
    accessLoaded,
    accessRoleCode,
    effectivePermissions,
    sessionReady,
    supabase,
    dataRefreshVersion,
  ]);

  useEffect(() => {
    if (!sessionReady || !accessLoaded) return;
    const syncFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const queryDeviceId = Number(params.get("vehicle"));
      if (Number.isSafeInteger(queryDeviceId) && queryDeviceId > 0) {
        setSelectedDeviceId(queryDeviceId);
        setMapFocusRequest((request) => request + 1);
      }

      const requestedSection = getDashboardSection(params.get("section"));
      const section = requestedSection && canOpenSection(requestedSection)
        ? requestedSection
        : canOpenSection("overview")
          ? "overview"
          : null;
      if (section) setActiveSection(section);

      const queryState = params.get("state");
      setVehicleStateFilter(
        section === "map" &&
          hasAccess("map.view") &&
          isDashboardVehicleState(queryState)
          ? queryState
          : "all",
      );
      setVehicleListStateFilter(
        section === "vehicles" &&
          hasAccess("vehicles.view") &&
          isDashboardVehicleState(queryState)
          ? queryState
          : "all",
      );

      const queryGroupId = params.get("group");
      const validGroupId = queryGroupId && isUuid(queryGroupId)
        ? queryGroupId
        : "all";
      setMapGroupFilter(
        section === "map" && hasAccess("groups.view")
          ? validGroupId
          : "all",
      );
      setAlertGroupFilterId(
        section === "alerts" && hasAccess("groups.view")
          ? validGroupId
          : "all",
      );
      setVehicleIncompleteOnly(
        section === "vehicles" &&
          hasAccess("vehicles.view") &&
          params.get("incomplete") === "true",
      );
      setShowDeletedVehicles(false);
      if (section === "vehicles") {
        setVehicleTab("vehicles");
        setVehicleListGroupFilter("all");
        if (params.get("incomplete") === "true") setSearch("");
      }

      const status = params.get("status");
      const category = params.get("category");
      setAlertStatusFilter(
        section === "alerts" &&
          hasAccess("alerts.view") &&
          isAlertStatusFilter(status)
          ? status
          : "all",
      );
      setAlertCategoryFilter(
        section === "alerts" &&
          hasAccess("alerts.view") &&
          isOverviewAlertCategory(category)
          ? category
          : "all",
      );
      if (section === "alerts") setAlertWorkspaceTab("events");
      if (section === "trips") setTripPeriod("today");
    };

    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, [accessLoaded, effectivePermissions, sessionReady]);

  useEffect(() => {
    if (!supabase || !sessionReady || !accessLoaded || !hasAccess("map.view")) {
      return;
    }

    const controller = new AbortController();

    const connectLive = async () => {
      let failures = 0;
      while (!controller.signal.aborted) {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          console.warn("Sessão ou configuração indisponível para a ligação em tempo real.");
          return;
        }

        const response = await fetch(`${baseUrl}/api/live`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "text/event-stream",
          },
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
          console.warn("A ligação em tempo real foi recusada pela API.");
          return;
        }
        if (!response.ok || !response.body) {
          throw new Error(`Ligação em tempo real indisponível (${response.status}).`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() || "";

          for (const event of events) {
            const line = event
              .split("\n")
              .find((item) => item.startsWith("data: "));
            if (!line) continue;

            let message: {
              devices?: Device[];
              positions?: Position[];
              events?: unknown[];
              accessChanged?: boolean;
              accessRevoked?: boolean;
            };
            try {
              message = JSON.parse(line.slice(6));
            } catch {
              console.warn("Mensagem em tempo real inválida.");
              continue;
            }
            failures = 0;

            if (message.accessChanged) {
              controller.abort();
              window.location.reload();
              return;
            }
            if (message.accessRevoked) {
              controller.abort();
              clearSessionData();
              setAuthError("O acesso desta conta foi revogado. Contacte o administrador.");
              const { error } = await supabase.auth.signOut();
              if (error) console.error("Sign out after access revocation failed:", error.message);
              setSessionReady(false);
              return;
            }

            if (message.devices?.length) {
              setDevices((current) => mergeDeviceUpdates(current, message.devices || []));
            }

            if (message.positions?.length) {
              setPositions((current) =>
                mergeLatestPositions(current, message.positions || []),
              );
            }

            if (Array.isArray(message.events) && message.events.length) {
              if (hasAccess("alerts.view")) {
                alertLiveRefreshRef.current?.(message.events);
                notificationLiveRefreshRef.current?.(message.events);
              }
              if ("Notification" in window) {
                for (const liveEvent of message.events as Array<{ type: string }>) {
                  if (Notification.permission === "granted") {
                    new Notification("Novo evento da frota", {
                      body: `Evento recebido: ${liveEvent.type}`,
                    });
                  }
                }
              }
            }
          }
        }
        if (!controller.signal.aborted) {
          console.warn("A ligação em tempo real terminou; será retomada.");
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn(
            "A ligação em tempo real foi interrompida; a actualização periódica mantém-se activa.",
            error,
          );
        }
      }
      if (controller.signal.aborted) break;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(failures++, 5));
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(done, delay);
        function done() {
          window.clearTimeout(timer);
          controller.signal.removeEventListener("abort", done);
          resolve();
        }
        controller.signal.addEventListener("abort", done, { once: true });
        if (controller.signal.aborted) done();
      });
      }
    };

    void connectLive();
    return () => controller.abort();
  }, [accessLoaded, accessRoleCode, effectivePermissions, sessionReady, supabase]);

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) {
      setAuthError("Configuração Supabase em falta.");
      return;
    }
    if (authLoading) return;
    setAuthError("");
    setAuthLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) setAuthError("Email ou senha inválida.");
      else setSessionReady(true);
    } catch {
      setAuthError("Falha de comunicação ao iniciar sessão. Tente novamente.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function sendPasswordRecovery(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) {
      setRecoveryError("Configuração Supabase em falta.");
      return;
    }
    if (recoveryLoading) return;
    const recoveryEmail = email.trim();
    if (!recoveryEmail) {
      setRecoveryError("Introduza o email associado à sua conta.");
      return;
    }

    setRecoveryError("");
    setRecoveryLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(recoveryEmail, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        setRecoveryError("Não foi possível enviar as instruções. Tente novamente mais tarde.");
        return;
      }
      setRecoverySent(true);
    } catch {
      setRecoveryError("Falha de comunicação ao solicitar a recuperação.");
    } finally {
      setRecoveryLoading(false);
    }
  }

  async function signOut() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) {
      showFeedback("error", "Não foi possível terminar a sessão.");
      return;
    }
    clearSessionData();
    setAuthError("");
    setSessionReady(false);
  }

  async function enableBrowserNotifications() {
    if (!("Notification" in window)) {
      setBrowserNotificationPermission("unsupported");
      showFeedback("error", "Este navegador não suporta notificações.");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setBrowserNotificationPermission(permission);
      showFeedback(
        permission === "granted" ? "success" : "info",
        permission === "granted"
          ? "Notificações do navegador ativadas."
          : "Permissão de notificações não concedida. Pode alterá-la nas definições do navegador.",
      );
    } catch {
      showFeedback("error", "Não foi possível pedir permissão para notificações.");
    }
  }

  async function createOrganization(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || accessRoleCode !== "developer") return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    setOrganizationCreateError("");
    setOrganizationCreateSaving(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setOrganizationCreateError("A sessão ou a ligação à plataforma está indisponível.");
        return;
      }
      const payload = {
        name: String(formData.get("organizationName") || "").trim(),
        kind: String(formData.get("organizationKind") || "customer"),
        contactName: String(formData.get("organizationContact") || "").trim() || undefined,
        email: String(formData.get("organizationEmail") || "").trim() || undefined,
        phone: String(formData.get("organizationPhone") || "").trim() || undefined,
        nuit: String(formData.get("organizationNuit") || "").trim() || undefined,
        planId: accessRoleCode === "developer"
          ? String(formData.get("organizationPlan") || "")
          : undefined,
        status: "active",
      };
      const response = await fetch(`${baseUrl}/api/organizations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setOrganizationCreateError(
          await apiFailureMessage(response, "Não foi possível criar a organização."),
        );
        return;
      }
      const organization = (await response.json()) as Organization;
      setOrganizations((current) => [...current, organization]);
      setOrganizationCreateOpen(false);
      form.reset();
      showFeedback("success", "Organização criada.");
    } catch {
      setOrganizationCreateError("Não foi possível criar a organização. Tente novamente.");
    } finally {
      setOrganizationCreateSaving(false);
    }
  }

  async function changeOrganizationPlan(
    organization: Organization,
    planId: string,
  ) {
    if (!supabase || accessRoleCode !== "developer" || !planId) return;
    const plan = planOptions.find((option) => option.id === planId);
    if (!plan) return;
    if (!await requestConfirmation({
      title: "Atribuir plano",
      description: `Confirma atribuir o plano ${plan.name} à organização ${organization.name}?`,
      confirmLabel: "Atribuir plano",
    })) return;
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      showFeedback("error", "A sessão ou a configuração da API está indisponível.");
      return;
    }
    try {
      const response = await fetch(
        `${baseUrl}/api/organizations/${organization.id}/plan`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ planId }),
        },
      );
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível alterar o plano"));
        return;
      }
      setOrganizations((current) => current.map((item) =>
        item.id === organization.id
          ? { ...item, planId: plan.id, planCode: plan.code }
          : item,
      ));
      showFeedback("success", `Plano ${plan.name} atribuído. O limite do plano-mãe continua aplicado.`);
    } catch {
      showFeedback("error", "Falha de comunicação ao alterar o plano.");
    }
  }

  async function changeOrganizationStatus(organization: Organization) {
    if (!supabase || accessRoleCode !== "developer" || organizationStatusSavingId) return;
    const status = organization.status === "active" ? "suspended" : "active";
    if (!await requestConfirmation({
      title: status === "suspended" ? "Suspender organização" : "Restaurar organização",
      description: status === "suspended"
        ? `Suspender ${organization.name} bloqueia o acesso dos seus utilizadores. Confirma?`
        : `Confirma restaurar ${organization.name}? Os restantes limites de acesso continuam aplicáveis.`,
      confirmLabel: status === "suspended" ? "Suspender" : "Restaurar",
      destructive: status === "suspended",
    })) return;
    setOrganizationStatusSavingId(organization.id);
    try {
      const { data } = await supabase.auth.getSession();
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!data.session?.access_token || !baseUrl) throw new Error("Sessão ou API indisponível.");
      const response = await fetch(`${baseUrl}/api/organizations/${encodeURIComponent(organization.id)}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${data.session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!response.ok) throw new Error(await apiFailureMessage(response, "Não foi possível alterar a organização"));
      const result: unknown = await response.json();
      if (!result || typeof result !== "object" || !("id" in result) || result.id !== organization.id ||
          !("status" in result) || result.status !== status) {
        throw new Error("Resposta inesperada; confirme o estado antes de repetir.");
      }
      setOrganizations((current) => current.map((item) => item.id === organization.id ? { ...item, status } : item));
      showFeedback("success", status === "suspended" ? "Organização suspensa." : "Organização restaurada.");
    } catch (error) {
      setOrganizationRefreshVersion((version) => version + 1);
      showFeedback("error", `${error instanceof Error ? error.message : "Falha de comunicação."} Confirme o estado antes de repetir.`);
    } finally {
      setOrganizationStatusSavingId(null);
    }
  }

  async function createVehicleGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const organizationId = String(formData.get("groupOrganization") || "");
    const name = String(formData.get("groupName") || "").trim();
    const description = String(formData.get("groupDescription") || "").trim();
    const deviceIds = Array.from(new Set(
      formData.getAll("deviceIds").map((value) => Number(String(value))),
    ));
    if (deviceIds.some((deviceId) => !Number.isSafeInteger(deviceId) || deviceId <= 0)) {
      setGroupCreateState((current) => ({
        ...current,
        error: "A seleção de veículos é inválida.",
      }));
      return;
    }

    setGroupCreateState((current) => ({ ...current, saving: true, error: "" }));
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setGroupCreateState((current) => ({
          ...current,
          error: "A sessão ou a configuração da API está indisponível.",
        }));
        return;
      }

      const response = await fetch(`${baseUrl}/api/groups`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          organizationId,
          name,
          description: description || undefined,
          deviceIds,
        }),
      });
      if (!response.ok) {
        const message = await apiFailureMessage(response, "Não foi possível criar o grupo");
        setGroupCreateState((current) => ({
          ...current,
          error: response.status === 409
            ? `Conflito na atribuição de veículos: ${message}`
            : message,
        }));
        return;
      }

      const createdGroup = await response.json() as VehicleGroup;
      setVehicleGroups((current) => [
        ...current,
        {
          ...createdGroup,
          vehicle_group_members: createdGroup.vehicle_group_members ??
            deviceIds.map((deviceId) => ({ traccar_device_id: deviceId })),
        },
      ]);
      form.reset();
      setGroupCreateState({
        organizationId: "",
        deviceIds: [],
        saving: false,
        error: "",
      });
      showFeedback("success", "Grupo criado.");
    } catch {
      setGroupCreateState((current) => ({
        ...current,
        error: "Falha de comunicação ao criar o grupo.",
      }));
    } finally {
      setGroupCreateState((current) => ({ ...current, saving: false }));
    }
  }

  function getDevicesForGroupOrganization(organizationId: string): Device[] {
    return devices.filter((device) =>
      !device.deletedAt &&
      (
        device.organizationId === organizationId ||
        device.customerOrganizationId === organizationId
      ),
    );
  }

  function startEditingVehicleGroup(group: VehicleGroup) {
    setEditingVehicleGroup({
      id: group.id,
      name: group.name,
      description: group.description || "",
      deviceIds: group.vehicle_group_members?.map(
        (member) => member.traccar_device_id,
      ) || [],
      saving: false,
      error: "",
    });
  }

  async function updateVehicleGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editingVehicleGroup) return;
    const formData = new FormData(event.currentTarget);
    const deviceIds = Array.from(new Set(
      formData.getAll("deviceIds").map((value) => Number(String(value))),
    ));
    if (deviceIds.some((deviceId) => !Number.isSafeInteger(deviceId) || deviceId <= 0)) {
      setEditingVehicleGroup((current) => current
        ? { ...current, error: "A seleção de veículos é inválida." }
        : current);
      return;
    }

    const groupId = editingVehicleGroup.id;
    const payload = {
      name: String(formData.get("groupEditName") || "").trim(),
      description: String(formData.get("groupEditDescription") || "").trim() || null,
      deviceIds,
    };
    setEditingVehicleGroup((current) => current
      ? { ...current, saving: true, error: "" }
      : current);

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setEditingVehicleGroup((current) => current
          ? { ...current, error: "A sessão ou a configuração da API está indisponível." }
          : current);
        return;
      }

      const response = await fetch(`${baseUrl}/api/groups/${groupId}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const message = await apiFailureMessage(response, "Não foi possível atualizar o grupo");
        setEditingVehicleGroup((current) => current
          ? {
              ...current,
              error: response.status === 409
                ? `Conflito na atribuição de veículos: ${message}`
                : message,
            }
          : current);
        return;
      }

      const updatedGroup = await response.json() as VehicleGroup;
      setVehicleGroups((current) => current.map((group) =>
        group.id === groupId
          ? {
              ...group,
              ...updatedGroup,
              vehicle_group_members: updatedGroup.vehicle_group_members ??
                deviceIds.map((deviceId) => ({ traccar_device_id: deviceId })),
            }
          : group,
      ));
      setEditingVehicleGroup(null);
      showFeedback("success", "Grupo atualizado.");
    } catch {
      setEditingVehicleGroup((current) => current
        ? { ...current, error: "Falha de comunicação ao atualizar o grupo." }
        : current);
    } finally {
      setEditingVehicleGroup((current) => current
        ? { ...current, saving: false }
        : current);
    }
  }

  async function markNotificationRead(notificationId: number) {
    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      showFeedback("error", "Não foi possível autenticar a atualização da notificação.");
      return;
    }
    try {
      const response = await fetch(`${baseUrl}/api/notifications/${notificationId}/read`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível marcar a notificação como lida"));
        return;
      }
      notificationMutationRef.current += 1;
      setNotifications((current) =>
        current.map((notification) =>
          notification.id === notificationId
            ? { ...notification, status: "read" }
            : notification,
        ),
      );
    } catch {
      showFeedback("error", "Falha de comunicação ao atualizar a notificação.");
    }
  }

  function getTripRange() {
    const now = new Date();
    if (tripPeriod === "today" ||
        tripPeriod === "week" ||
        tripPeriod === "month") {
      const offsetMs = 2 * 60 * 60 * 1000;
      const maputoNow = new Date(now.getTime() + offsetMs);
      const todayStart = Date.UTC(
        maputoNow.getUTCFullYear(),
        maputoNow.getUTCMonth(),
        maputoNow.getUTCDate(),
      ) - offsetMs;
      const start = tripPeriod === "month"
        ? Date.UTC(maputoNow.getUTCFullYear(), maputoNow.getUTCMonth(), 1) - offsetMs
        : todayStart - (tripPeriod === "week" ? 6 : 0) * 24 * 60 * 60 * 1000;
      return {
        from: new Date(start).toISOString(),
        to: now.toISOString(),
      };
    }
    if (tripPeriod === "custom") {
      if (!customFrom || !customTo) {
        showFeedback("error", "Selecione as datas inicial e final para aplicar o período.");
        return null;
      }
      if (customFrom > customTo) {
        showFeedback("error", "A data inicial não pode ser posterior à data final.");
        return null;
      }
      const endOfSelectedDay = new Date(`${customTo}T23:59:59+02:00`);
      return {
        from: new Date(`${customFrom}T00:00:00+02:00`).toISOString(),
        to: new Date(Math.min(endOfSelectedDay.getTime(), Date.now())).toISOString(),
      };
    }
    return null;
  }

  function clearTripReport() {
    tripReportRequestRef.current += 1;
    tripLoadRequestRef.current += 1;
    setTrips([]);
    setTripsLoading(false);
    setTripsLoadError("");
    setTripStopDurations({});
    setTripReportDeviceIds([]);
    setTripFailedIds([]);
    setSelectedTrip(null);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripStops([]);
  }

  async function loadTrips() {
    if (!supabase) return;
    const ids = activeSection === "trips"
      ? selectedTripDeviceIds
      : selectedDevice ? [selectedDevice.id] : [];
    if (!ids.length || ids.length > 50) {
      clearTripReport();
      setTripsLoadError("Selecione entre 1 e 50 veículos.");
      return;
    }
    const reportRequest = ++tripReportRequestRef.current;
    tripLoadRequestRef.current += 1;
    const { data } = await supabase.auth.getSession();
    if (reportRequest !== tripReportRequestRef.current) return;
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      const message = "A sessão ou a configuração da API está indisponível.";
      setTripsLoading(false);
      setTripsLoadError(message);
      showFeedback("error", message);
      return;
    }

    const range = getTripRange();
    if (!range) {
      setTripsLoading(false);
      return;
    }
    setTripsLoading(true);
    setTripsLoadError("");
    setTripFailedIds([]);
    setTripStopDurations({});
    setSelectedTrip(null);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripStops([]);

    try {
      const params = ids.length === 1
        ? reportRangeParams({ deviceId: ids[0], ...range })
        : new URLSearchParams({ from: range.from, to: range.to });
      if (ids.length > 1) ids.forEach((id) => params.append("deviceIds", String(id)));
      const response = await fetch(
        `${baseUrl}/api/reports/trips${ids.length > 1 ? "/batch" : ""}?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        },
      );
      if (reportRequest !== tripReportRequestRef.current) return;
      if (!response.ok) {
        setTrips([]);
        const message = await apiFailureMessage(response, "Não foi possível carregar as viagens");
        if (reportRequest !== tripReportRequestRef.current) return;
        setTripsLoadError(message);
        showFeedback("error", message);
        return;
      }
      const report: unknown = await response.json();
      if (reportRequest !== tripReportRequestRef.current) return;
      let reports: unknown[];
      let failedIds: number[] = [];
      let successfulIds = ids;
      if (ids.length === 1 && Array.isArray(report)) {
        reports = report;
      } else if (ids.length > 1 && report && typeof report === "object" &&
        "tripsByDevice" in report && "failedDeviceIds" in report &&
        report.tripsByDevice && typeof report.tripsByDevice === "object" &&
        !Array.isArray(report.tripsByDevice) && Array.isArray(report.failedDeviceIds) &&
        report.failedDeviceIds.every((id: unknown) => typeof id === "number" && ids.includes(id)) &&
        Object.entries(report.tripsByDevice).every(([id, value]) => ids.includes(Number(id)) && Array.isArray(value))) {
        const batch = report as TripsBatchResponse;
        failedIds = batch.failedDeviceIds;
        successfulIds = ids.filter((id) => Object.prototype.hasOwnProperty.call(batch.tripsByDevice, String(id)));
        const omittedIds = ids.filter((id) => !successfulIds.includes(id) && !failedIds.includes(id));
        failedIds = [...failedIds, ...omittedIds];
        reports = successfulIds.flatMap((id) => batch.tripsByDevice[String(id)].map((trip) =>
          trip && typeof trip === "object" && !("deviceId" in trip) ? { ...trip, deviceId: id } : trip));
      } else {
        throw new TypeError("Formato de viagens inesperado.");
      }
      setTrips(normalizeTripReports(reports));
      setTripReportDeviceIds(ids);
      setTripFailedIds(failedIds);
      let stopsFailed = failedIds.length > 0;
      const stopDurations: Record<number, number | null> = {};
      successfulIds.forEach((id) => { stopDurations[id] = null; });
      for (let offset = 0; offset < successfulIds.length; offset += 4) {
        const batchDeviceIds = successfulIds.slice(offset, offset + 4);
        const results = await Promise.all(batchDeviceIds.map(async (deviceId) => {
          try {
            const stopResponse = await fetch(`${baseUrl}/api/reports/stops?${reportRangeParams({ deviceId, ...range })}`, {
              headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
            });
            if (!stopResponse.ok) return { deviceId, duration: null };
            const stops: unknown = await stopResponse.json();
            if (!Array.isArray(stops)) return { deviceId, duration: null };
            let total = 0;
            for (const stop of stops) {
              if (!stop || typeof stop !== "object") return { deviceId, duration: null };
              const duration = typeof stop.duration === "number" ? stop.duration :
                Date.parse(stop.endTime) - Date.parse(stop.startTime);
              if (!Number.isFinite(duration) || duration < 0) return { deviceId, duration: null };
              total += duration;
            }
            return { deviceId, duration: total };
          } catch {
            return { deviceId, duration: null };
          }
        }));
        if (reportRequest !== tripReportRequestRef.current) return;
        for (const result of results) {
          stopDurations[result.deviceId] = result.duration;
          if (result.duration === null) stopsFailed = true;
        }
      }
      setTripStopDurations(stopDurations);
      if (stopsFailed && !failedIds.length) showFeedback("error", "Não foi possível calcular o tempo parado para todos os veículos.");
    } catch {
      if (reportRequest !== tripReportRequestRef.current) return;
      setTrips([]);
      const message = "Falha de comunicação ao carregar as viagens.";
      setTripsLoadError(message);
      showFeedback("error", message);
    } finally {
      if (reportRequest === tripReportRequestRef.current) setTripsLoading(false);
    }
  }

  async function updateAlertStatus(
    eventId: number,
    status: "acknowledged" | "resolved",
  ) {
    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      showFeedback("error", "A sessão ou a configuração da API está indisponível.");
      return;
    }

    try {
      const response = await fetch(`${baseUrl}/api/alerts/${eventId}/ack`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status }),
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível atualizar o alerta"));
        return;
      }
      alertMutationRef.current += 1;
      setAlerts((current) =>
        current.map((alert) =>
          alert.event_id === eventId ? { ...alert, status } : alert,
        ),
      );
      showFeedback("success", status === "acknowledged" ? "Alerta reconhecido." : "Alerta resolvido.");
    } catch {
      showFeedback("error", "Falha de comunicação ao atualizar o alerta.");
    }
  }

  function openSpeedRuleForm(device?: Device) {
    if (!canManageVehicleSpeedRules()) return;
    const target = device ?? devices.find((item) => !item.deletedAt);
    setSpeedRuleDeviceId(target ? String(target.id) : "");
    setSpeedRuleValue(
      target?.speedLimitKmh == null ? "" : String(target.speedLimitKmh),
    );
    setSpeedRuleFeedback(null);
    setSpeedRuleFormOpen(true);
    setAlertWorkspaceTab("rules");
  }

  async function saveSpeedLimitRule(removeLimit = false) {
    if (!canManageVehicleSpeedRules()) {
      setSpeedRuleFeedback({
        kind: "error",
        message: "Não tem permissão para alterar regras de velocidade.",
      });
      return;
    }
    if (!supabase) {
      setSpeedRuleFeedback({
        kind: "error",
        message: "A sessão de autenticação está indisponível.",
      });
      return;
    }

    const deviceId = Number(speedRuleDeviceId);
    const device = devices.find(
      (item) => item.id === deviceId && !item.deletedAt,
    );
    const parsedLimit = speedRuleValue.trim() === ""
      ? null
      : Number(speedRuleValue);
    if (
      !Number.isSafeInteger(deviceId) ||
      deviceId <= 0 ||
      !device ||
      (!removeLimit &&
        parsedLimit !== null &&
        (!Number.isInteger(parsedLimit) ||
          parsedLimit < 1 ||
          parsedLimit > 300))
    ) {
      setSpeedRuleFeedback({
        kind: "error",
        message: "Escolha um veículo e indique um limite inteiro entre 1 e 300 km/h ou deixe o campo vazio.",
      });
      return;
    }

    setSpeedRuleSaving(true);
    setSpeedRuleFeedback(null);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        throw new Error("A sessão ou a configuração da API está indisponível.");
      }

      const response = await fetch(`${baseUrl}/api/devices/${deviceId}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          speedLimitKmh: removeLimit ? null : parsedLimit,
        }),
      });
      if (!response.ok) {
        throw new Error(await apiFailureMessage(
          response,
          "Não foi possível guardar a regra de velocidade.",
        ));
      }

      let savedRule: unknown;
      try {
        savedRule = await response.json();
      } catch {
        savedRule = null;
      }
      const updatedLimit = removeLimit ? null : parsedLimit;
      if (!hasConfirmedSpeedLimit(savedRule, updatedLimit)) {
        throw new Error(
          "A API não confirmou o limite guardado. A regra não foi confirmada.",
        );
      }

      speedLimitMutationsRef.current.set(
        deviceId,
        (speedLimitMutationsRef.current.get(deviceId) ?? 0) + 1,
      );
      setDevices((current) => current.map((item) =>
        item.id === deviceId
          ? { ...item, speedLimitKmh: updatedLimit }
          : item,
      ));
      setSpeedRuleValue(updatedLimit === null ? "" : String(updatedLimit));
      setSpeedRuleFormOpen(false);
      setSpeedRuleFeedback({
        kind: "success",
        message: updatedLimit === null
          ? "Limite removido."
          : "Regra de excesso de velocidade guardada.",
      });
    } catch (error) {
      setSpeedRuleFeedback({
        kind: "error",
        message: error instanceof Error
          ? error.message
          : "Não foi possível guardar a regra.",
      });
    } finally {
      setSpeedRuleSaving(false);
    }
  }

  async function saveVehicle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setVehicleFormSaving(true);
    setVehicleFormError("");

    const form = new FormData(event.currentTarget);
    const year = String(form.get("year") || "").trim();
    const payload = {
      name: String(form.get("name") || "").trim(),
      plate: String(form.get("plate") || "").trim() || undefined,
      brand: String(form.get("brand") || "").trim() || undefined,
      model: String(form.get("model") || "").trim() || undefined,
      year: year ? Number(year) : undefined,
      vehicleType: String(form.get("vehicleType") || "").trim() || undefined,
      imei: String(form.get("imei") || "").trim(),
      ownerName: String(form.get("ownerName") || "").trim() || undefined,
      color: String(form.get("color") || "").trim() || undefined,
      photoUrl: String(form.get("photoUrl") || "").trim() || undefined,
      organizationId: String(form.get("organizationId") || "").trim() || undefined,
      chassis: String(form.get("chassis") || "").trim() || undefined,
      simPhone: String(form.get("simPhone") || "").trim() || undefined,
    };
    if (!payload.name || !payload.plate || !payload.imei) {
      setVehicleFormError("Preencha nome, matrícula e IMEI.");
      setVehicleFormSaving(false);
      return;
    }

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) throw new Error("API não configurada.");

      const response = await fetch(`${baseUrl}/api/devices`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Não foi possível cadastrar o veículo.");

      setVehicleFormOpen(false);
      setSelectedDeviceId(Number(result.id));
      const { data: refreshData } = await supabase.auth.getSession();
      const refreshToken = refreshData.session?.access_token;
      if (refreshToken && baseUrl) {
        const deviceResponse = await fetch(`${baseUrl}/api/devices`, {
          headers: { Authorization: `Bearer ${refreshToken}` },
          cache: "no-store",
        });
        if (deviceResponse.ok) setDevices((await deviceResponse.json()) as Device[]);
      }
      showFeedback("success", "Veículo cadastrado.");
    } catch (error) {
      setVehicleFormError(error instanceof Error ? error.message : "Falha ao cadastrar.");
    } finally {
      setVehicleFormSaving(false);
    }
  }

  async function saveGeofence(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setGeofenceFormError("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const rawDeviceIds = form.getAll("deviceIds")
      .map((value) => String(value).trim())
      .filter(Boolean);
    const deviceIds = rawDeviceIds.map(Number);
    if (deviceIds.some((value) => !Number.isInteger(value) || value <= 0)) {
      showFeedback("error", "Indique IDs de veículos válidos, separados por vírgulas.");
      return;
    }
    const payload = {
      name: String(form.get("name") || "").trim(),
      description: String(form.get("description") || "").trim() || undefined,
      area: String(form.get("area") || "").trim(),
      deviceIds: Array.from(new Set(deviceIds)),
    };
    if (!payload.area) {
      setGeofenceFormError("Defina a área da geocerca no mapa antes de guardar.");
      return;
    }
    if (!payload.deviceIds.length) {
      setGeofenceFormError("Atribua a geocerca a pelo menos um veículo para que possa gerar eventos.");
      return;
    }
    if (payload.name.length < 2) {
      setGeofenceFormError("O nome deve ter pelo menos 2 caracteres.");
      return;
    }

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }
      const response = await fetch(`${baseUrl}/api/geofences`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível criar a geocerca"));
        return;
      }
      const created = (await response.json()) as Geofence;
      setGeofences((current) => [...current, created]);
      formElement.reset();
      const nextDeviceSelection = selectedDevice ? [selectedDevice.id] : [];
      setGeofenceSelectedDeviceIds(nextDeviceSelection);
      setGeofenceDraftDeviceIds(nextDeviceSelection);
      setGeofenceVehiclePickerOpen(false);
      setGeofenceDraftCenter(null);
      setGeofenceDraftPoints([]);
      setGeofenceDraftMode("circle");
      showFeedback("success", "Geocerca criada e atribuída ao(s) veículo(s).");
    } catch {
      showFeedback("error", "Falha de comunicação ao criar a geocerca.");
    }
  }

  async function deleteGeofence(geofenceId: number) {
    if (!supabase || !await requestConfirmation({
      title: "Eliminar geocerca",
      description: "Esta acção será registada na auditoria. Pretende continuar?",
      confirmLabel: "Eliminar geocerca",
      destructive: true,
    })) return;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }
      const response = await fetch(`${baseUrl}/api/geofences/${geofenceId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível eliminar a geocerca"));
        return;
      }
      setGeofences((current) => current.filter((geofence) => geofence.id !== geofenceId));
      showFeedback("success", "Geocerca eliminada.");
    } catch {
      showFeedback("error", "Falha de comunicação ao eliminar a geocerca.");
    }
  }

  async function createUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || userCreateSaving || userCreatePartial) return;
    setUserCreateSaving(true);
    setUserCreateError("");

    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") || "");
    if (password !== String(form.get("passwordConfirmation") || "")) {
      setUserCreateError("As senhas não coincidem.");
      setUserCreateSaving(false);
      return;
    }

    const deviceIds = Array.from(new Set(
      form.getAll("deviceIds").map((value) => Number(String(value))),
    ));
    const payload = {
      email: String(form.get("email") || "").trim().toLowerCase(),
      password,
      displayName: String(form.get("displayName") || "").trim(),
      role: String(form.get("role") || "viewer"),
      organizationId: accessRoleCode === "developer"
        ? String(form.get("organizationId") || "") || undefined
        : undefined,
      planId: accessRoleCode === "developer" && userCreateRole === "owner" && !userCreateOrganizationId
        ? String(form.get("planId") || "") : undefined,
      deviceIds,
    };
    if (accessRoleCode === "developer" && payload.role === "owner" && !payload.organizationId &&
      (!activePlanOptions.some((plan) => plan.id === payload.planId) || deviceIds.length > 0)) {
      setUserCreateError("Escolha um plano ativo e atribua veículos após criar o Admin.");
      setUserCreateSaving(false);
      return;
    }
    if (payload.displayName.length < 2) {
      setUserCreateError("O nome deve ter pelo menos 2 caracteres.");
      setUserCreateSaving(false);
      return;
    }

    const scope = `${accessRoleCode}:${userCreateOrganizationId}:${userCreateRole}`;
    const selectedPreset = userCreatePreset?.scope === scope ? userCreatePreset : null;
    const customPermissions = selectedPreset &&
      (selectedPreset.permissions.length !== selectedPreset.preset.permissions.length ||
        selectedPreset.permissions.some((permission) => !selectedPreset.preset.permissions.includes(permission)))
      ? [...selectedPreset.permissions] : null;
    let postStarted = false;
    let createdId: string | null = null;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setUserCreateError("A sessão ou a configuração da API está indisponível.");
        return;
      }

      postStarted = true;
      const response = await fetch(`${baseUrl}/api/access/users`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const message = await apiFailureMessage(response, "Não foi possível criar o utilizador");
        if (response.status >= 500) {
          setUserCreatePartial(`${message} Confirme se a conta foi criada antes de repetir.`);
          setUsersRefreshVersion((version) => version + 1);
        } else {
          setUserCreateError(message);
        }
        return;
      }

      const created = await response.json() as {
        id: string;
        email: string;
        displayName: string;
        role: string;
        deviceIds: number[];
        organizationId: string;
      };
      if (!created || typeof created.id !== "string" || !created.id) {
        throw new Error("A API não confirmou o identificador da conta.");
      }
      createdId = created.id;
      setFleetUsers((current) => [
        ...current,
        {
          ...created,
          disabled: false,
          createdAt: new Date().toISOString(),
        },
      ]);
      if (payload.role === "owner" && !payload.organizationId) {
        setOrganizationRefreshVersion((version) => version + 1);
      }
      if (customPermissions) {
        const usersResponse = await fetch(`${baseUrl}/api/access/users`, {
          headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
        });
        if (!usersResponse.ok) throw new Error("Não foi possível verificar os limites da nova conta.");
        const users: unknown = await usersResponse.json();
        const createdUser: unknown = Array.isArray(users)
          ? users.find((user: unknown) => user && typeof user === "object" && "id" in user && user.id === createdId)
          : null;
        if (!createdUser || typeof createdUser !== "object" ||
            !("playbackMaxDays" in createdUser) || typeof createdUser.playbackMaxDays !== "number" ||
            !Number.isInteger(createdUser.playbackMaxDays) || createdUser.playbackMaxDays < 0 || createdUser.playbackMaxDays > 365 ||
            !("sensitivePermissions" in createdUser) || !Array.isArray(createdUser.sensitivePermissions) ||
            !createdUser.sensitivePermissions.every((permission: unknown) => typeof permission === "string")) {
          throw new Error("Não foi possível confirmar os limites e permissões sensíveis da nova conta.");
        }
        const permissionsResponse = await fetch(`${baseUrl}/api/access/users/${encodeURIComponent(created.id)}/permissions`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            preset: null,
            permissions: customPermissions,
            sensitivePermissions: createdUser.sensitivePermissions,
            playbackMaxDays: createdUser.playbackMaxDays,
          }),
        });
        if (!permissionsResponse.ok) throw new Error(await apiFailureMessage(permissionsResponse, "Não foi possível aplicar as permissões"));
        const result: unknown = await permissionsResponse.json();
        const returnedPermissions = result && typeof result === "object" && "permissions" in result ? result.permissions : null;
        const returnedSensitive = result && typeof result === "object" && "sensitive_permissions" in result ? result.sensitive_permissions : null;
        if (!Array.isArray(returnedPermissions) || returnedPermissions.length !== customPermissions.length ||
            !customPermissions.every((permission) => returnedPermissions.includes(permission)) ||
            !Array.isArray(returnedSensitive) || returnedSensitive.length !== createdUser.sensitivePermissions.length ||
            !createdUser.sensitivePermissions.every((permission: string) => returnedSensitive.includes(permission)) ||
            !result || typeof result !== "object" || !("playback_max_days" in result) ||
            result.playback_max_days !== createdUser.playbackMaxDays) {
          throw new Error("A API não confirmou as permissões e os limites pretendidos.");
        }
        setUsersRefreshVersion((version) => version + 1);
      }
      setUserCreateOpen(false);
      setUserCreateDeviceIds([]);
      showFeedback(
        "success",
        "Utilizador criado. A conta já está ativa; partilhe a senha inicial por um canal seguro.",
      );
    } catch (error) {
      if (postStarted) {
        setUsersRefreshVersion((version) => version + 1);
        setUserCreatePartial(createdId
          ? `A conta ${payload.email} foi criada e está ativa, mas as permissões personalizadas não foram confirmadas. ${error instanceof Error ? error.message : ""} Verifique e ajuste as permissões antes de entregar a senha.`
          : "Não foi possível confirmar a criação. Verifique a lista de utilizadores antes de repetir.");
      } else {
        setUserCreateError("Falha de comunicação ao criar o utilizador.");
      }
    } finally {
      setUserCreateSaving(false);
    }
  }

  async function updateUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editingUser) return;

    const form = new FormData(event.currentTarget);
    const deviceIds = Array.from(new Set(
      form.getAll("deviceIds").map((value) => Number(String(value))),
    ));
    if (deviceIds.some((value) => !Number.isInteger(value) || value <= 0)) {
      setUserEditError("A seleção de veículos é inválida. Atualize a página e tente novamente.");
      return;
    }
    const payload = {
      displayName: String(form.get("displayName") || "").trim(),
      role: String(form.get("role") || "") as FleetUser["role"],
      deviceIds: Array.from(new Set(deviceIds)),
    };
    if (payload.displayName.length < 2) {
      setUserEditError("O nome deve ter pelo menos 2 caracteres.");
      return;
    }
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setUserEditError("A sessão ou a configuração da API está indisponível.");
        return;
      }

      const response = await fetch(`${baseUrl}/api/access/users/${editingUser.id}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setUserEditError(await apiFailureMessage(response, "Não foi possível atualizar o utilizador"));
        return;
      }

      setFleetUsers((current) =>
        current.map((user) =>
          user.id === editingUser.id
            ? {
                ...user,
                displayName: payload.displayName,
                role: payload.role,
                deviceIds: payload.deviceIds,
              }
            : user,
        ),
      );
      setEditingUser(null);
      setUserEditError("");
      showFeedback("success", "Utilizador atualizado.");
    } catch {
      setUserEditError("Falha de comunicação ao atualizar o utilizador.");
    }
  }

  async function changeUserLifecycle(user: FleetUser, action: UserLifecycleAction | "unblock", body: Record<string, unknown>) {
    if (!supabase || lifecycleSaving) return false;
    setLifecycleSaving(true);
    setLifecycleError("");
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) throw new Error("A sessão ou a configuração da API está indisponível.");
      const response = await fetch(`${baseUrl}/api/access/users/${encodeURIComponent(user.id)}/${action}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setUsersRefreshVersion((version) => version + 1);
      setDeletionRequestsRefreshVersion((version) => version + 1);
      if (!response.ok) {
        const message = await apiFailureMessage(response, "Não foi possível alterar a conta");
        setLifecycleError(message);
        showFeedback("error", message);
        return false;
      }
      const result: unknown = await response.json().catch(() => null);
      const payload = result && typeof result === "object" ? result as Record<string, unknown> : null;
      const isRequest = action === "delete" && accessRoleCode !== "developer";
      const expectedStatus = action === "block" ? "disabled" : action === "delete" ? "deleted" : "active";
      if (!payload || (isRequest
        ? response.status !== 202 || payload.status !== "pending" || typeof payload.requestId !== "string"
        : response.status !== 200 || payload.id !== user.id || payload.status !== expectedStatus)) {
        throw new Error("Resposta inesperada; confirme o estado da conta e da auditoria antes de repetir.");
      }
      showFeedback("success", action === "delete" && accessRoleCode !== "developer"
        ? "Pedido de eliminação enviado."
        : action === "block" ? "Utilizador desativado."
          : action === "unblock" ? "Utilizador reativado."
            : action === "restore" ? "Utilizador restaurado." : "Utilizador eliminado.");
      return true;
    } catch (error) {
      setUsersRefreshVersion((version) => version + 1);
      setDeletionRequestsRefreshVersion((version) => version + 1);
      const message = error instanceof TypeError
        ? "Falha de comunicação; confirme o estado da conta antes de repetir."
        : error instanceof Error ? error.message : "Não foi possível alterar a conta.";
      setLifecycleError(message);
      showFeedback("error", message);
      return false;
    } finally {
      setLifecycleSaving(false);
    }
  }

  async function submitUserLifecycle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lifecycleAction) return;
    const form = new FormData(event.currentTarget);
    let body: Record<string, unknown>;
    if (lifecycleAction.action === "block") {
      const value = String(form.get("blockedUntil") || "");
      const timestamp = lifecycleDuration === "temporary" ? Date.parse(value) : null;
      if (timestamp !== null && (!Number.isFinite(timestamp) || timestamp <= Date.now())) {
        setLifecycleError("Escolha uma data e hora futuras.");
        return;
      }
      body = { blockedUntil: timestamp === null ? null : new Date(timestamp).toISOString() };
    } else {
      const reason = String(form.get("reason") || "").trim();
      if (reason.length < 3 || reason.length > 500) {
        setLifecycleError("O motivo deve ter entre 3 e 500 caracteres.");
        return;
      }
      body = { reason };
    }
    if (await changeUserLifecycle(lifecycleAction.user, lifecycleAction.action, body)) {
      setLifecycleAction(null);
    }
  }

  async function reviewDeletionRequest(request: DeletionRequest, decision: "approve" | "reject") {
    if (!supabase || reviewingRequestId) return;
    setReviewingRequestId(request.id);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) throw new Error("A sessão ou a configuração da API está indisponível.");
      const response = await fetch(`${baseUrl}/api/access/deletion-requests/${encodeURIComponent(request.id)}/${decision}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível rever o pedido"));
      } else {
        const result: unknown = await response.json().catch(() => null);
        const payload = result && typeof result === "object" ? result as Record<string, unknown> : null;
        if (response.status !== 200 || !payload || payload.requestId !== request.id ||
            payload.status !== (decision === "approve" ? "approved" : "rejected")) {
          throw new Error("Resposta inesperada; confirme o estado do pedido e da auditoria antes de repetir.");
        }
        showFeedback("success", decision === "approve" ? "Eliminação confirmada." : "Pedido rejeitado.");
      }
    } catch (error) {
      showFeedback("error", error instanceof TypeError
        ? "Falha de comunicação; confirme o estado do pedido antes de repetir."
        : error instanceof Error ? error.message : "Não foi possível rever o pedido.");
    } finally {
      setUsersRefreshVersion((version) => version + 1);
      setDeletionRequestsRefreshVersion((version) => version + 1);
      setReviewingRequestId(null);
    }
  }

  async function updateUserPermissions(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editingUser) return;

    const form = new FormData(event.currentTarget);
    const playbackMaxDays = Number(form.get("playbackMaxDays"));
    if (!Number.isInteger(playbackMaxDays) || playbackMaxDays < 0 || playbackMaxDays > 365) {
      setUserPermissionsError("O limite de reprodução deve ser um número entre 0 e 365 dias.");
      return;
    }

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setUserPermissionsError("A sessão ou a configuração da API está indisponível.");
        return;
      }

      const payload = {
        preset: String(form.get("preset") || "") || null,
        permissions: form.getAll("permissions").map(String),
        sensitivePermissions: form.getAll("sensitivePermissions").map(String),
        playbackMaxDays,
      };
      const response = await fetch(
        `${baseUrl}/api/access/users/${editingUser.id}/permissions`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        setUserPermissionsError(await apiFailureMessage(response, "Não foi possível atualizar as permissões"));
        return;
      }

      const result = await response.json() as {
        preset: string | null;
        permissions: string[];
        sensitive_permissions: string[];
        playback_max_days: number;
      };
      const updatedFields = {
        preset: result.preset,
        permissions: result.permissions,
        sensitivePermissions: result.sensitive_permissions,
        playbackMaxDays: result.playback_max_days,
      };
      setFleetUsers((current) =>
        current.map((user) =>
          user.id === editingUser.id ? { ...user, ...updatedFields } : user,
        ),
      );
      setEditingUser((current) =>
        current?.id === editingUser.id
          ? { ...current, ...updatedFields }
          : current,
      );
      setUserPermissionsError("");
      showFeedback("success", "Permissões do utilizador atualizadas.");
    } catch {
      setUserPermissionsError("Falha de comunicação ao atualizar as permissões.");
    }
  }

  async function updateUserPassword(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (!supabase || !editingUser) return;
    const form = event.currentTarget.form;
    if (!form) return;
    const formData = new FormData(form);
    const password = String(formData.get("adminPassword") || "");
    const confirmation = String(formData.get("adminPasswordConfirmation") || "");
    if (password.length < 12) {
      setUserEditError("A password deve ter pelo menos 12 caracteres.");
      return;
    }
    if (password !== confirmation) {
      setUserEditError("A password e a confirmação não coincidem.");
      return;
    }
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      setUserEditError("A sessão ou a configuração da API está indisponível.");
      return;
    }
    try {
      const response = await fetch(`${baseUrl}/api/access/users/${editingUser.id}/password`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        setUserEditError(await apiFailureMessage(response, "Não foi possível alterar a password"));
        return;
      }
      form.reset();
      setUserEditError("");
      showFeedback("success", "Password do utilizador alterada.");
    } catch {
      setUserEditError("Falha de comunicação ao alterar a password.");
    }
  }

  async function sendUserRecoveryEmail() {
    if (!supabase || !editingUser) return;
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      setUserEditError("A sessão ou a configuração da API está indisponível.");
      return;
    }
    try {
      const response = await fetch(
        `${baseUrl}/api/access/users/${editingUser.id}/recovery-email`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!response.ok) {
        setUserEditError(await apiFailureMessage(response, "Não foi possível enviar recuperação"));
        return;
      }
      setUserEditError("");
      showFeedback("success", "Email de recuperação enviado.");
    } catch {
      setUserEditError("Falha de comunicação ao enviar recuperação.");
    }
  }

  async function revokeUserSessions() {
    if (!supabase || !editingUser) return;
    if (!await requestConfirmation({
      title: "Encerrar sessões",
      description: `As sessões de ${editingUser.displayName || "este utilizador"} serão encerradas e será necessário iniciar sessão novamente.`,
      confirmLabel: "Encerrar sessões",
      destructive: true,
    })) {
      return;
    }
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      setUserEditError("A sessão ou a configuração da API está indisponível.");
      return;
    }
    try {
      const response = await fetch(
        `${baseUrl}/api/access/users/${editingUser.id}/revoke-sessions`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!response.ok) {
        setUserEditError(await apiFailureMessage(response, "Não foi possível encerrar as sessões"));
        return;
      }
      setUserEditError("");
      setEditingUser(null);
      showFeedback("success", "Sessões de acesso encerradas. O utilizador terá de iniciar sessão novamente.");
    } catch {
      setUserEditError("Falha de comunicação ao encerrar as sessões.");
    }
  }

  async function updateVehicle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editingVehicle) return;

    const form = new FormData(event.currentTarget);
    const year = String(form.get("year") || "").trim();
    const payload = {
      name: String(form.get("name") || "").trim(),
      plate: String(form.get("plate") || "").trim() || undefined,
      brand: String(form.get("brand") || "").trim() || undefined,
      model: String(form.get("model") || "").trim() || undefined,
      year: year ? Number(year) : undefined,
      vehicleType: String(form.get("vehicleType") || "").trim() || undefined,
      imei: String(form.get("imei") || "").trim() || undefined,
      ownerName: String(form.get("ownerName") || "").trim() || undefined,
      color: String(form.get("color") || "").trim() || undefined,
      photoUrl: String(form.get("photoUrl") || "").trim() || undefined,
      organizationId: String(form.get("organizationId") || "").trim() || undefined,
      chassis: String(form.get("chassis") || "").trim() || undefined,
      simPhone: String(form.get("simPhone") || "").trim() || undefined,
    };

    if (payload.name.length < 2 || !payload.plate ||
        (accessRoleCode === "developer" && !payload.imei)) {
      setVehicleEditError("Preencha nome, matrícula e, quando solicitado, IMEI.");
      return;
    }

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setVehicleEditError("A sessão ou a configuração da API está indisponível.");
        return;
      }
      const response = await fetch(`${baseUrl}/api/devices/${editingVehicle.id}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setVehicleEditError(await apiFailureMessage(response, "Não foi possível atualizar o veículo"));
        return;
      }

      setDevices((current) =>
        current.map((device) =>
          device.id === editingVehicle.id
            ? {
                ...device,
                name: payload.name,
                plate: payload.plate || null,
                brand: payload.brand || null,
                model: payload.model || null,
                year: payload.year || null,
                vehicleType: payload.vehicleType || null,
                imei: payload.imei || device.imei || null,
                ownerName: payload.ownerName || null,
                color: payload.color || null,
                photoUrl: payload.photoUrl || null,
              }
            : device,
        ),
      );
      setEditingVehicle(null);
      setVehicleEditError("");
      showFeedback("success", "Veículo atualizado.");
    } catch {
      setVehicleEditError("Falha de comunicação ao atualizar o veículo.");
    }
  }

  async function deleteVehicle(vehicleId: number) {
    if (!supabase || !await requestConfirmation({
      title: "Eliminar veículo",
      description: "O veículo deixará de aparecer na frota activa. O registo e o histórico serão preservados e a acção ficará na auditoria.",
      confirmLabel: "Eliminar veículo",
      destructive: true,
    })) return;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }
      const response = await fetch(`${baseUrl}/api/devices/${vehicleId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível eliminar o veículo"));
        return;
      }

      const deletedAt = new Date().toISOString();
      const deletedVehicle = devices.find((device) => device.id === vehicleId);
      setDevices((current) => current.filter((device) => device.id !== vehicleId));
      if (deletedVehicle && accessRoleCode === "developer") {
        setDeletedVehicles((current) => [
          { ...deletedVehicle, deletedAt },
          ...current.filter((device) => device.id !== vehicleId),
        ]);
      }
      if (selectedDeviceId === vehicleId) setSelectedDeviceId(undefined);
      showFeedback("success", "Veículo marcado como eliminado. O histórico foi preservado.");
    } catch {
      showFeedback("error", "Falha de comunicação ao eliminar o veículo.");
    }
  }

  async function restoreVehicle(vehicleId: number) {
    if (accessRoleCode !== "developer" || !supabase) return;
    if (!await requestConfirmation({
      title: "Restaurar veículo",
      description: "O veículo voltará a aparecer na frota activa. Pretende continuar?",
      confirmLabel: "Restaurar veículo",
    })) return;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }
      const response = await fetch(`${baseUrl}/api/devices/${vehicleId}/restore`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível restaurar o veículo"));
        return;
      }
      setDeletedVehicles((current) => current.filter((device) => device.id !== vehicleId));
      setDataRefreshVersion((version) => version + 1);
      showFeedback("success", "Veículo restaurado.");
    } catch {
      showFeedback("error", "Falha de comunicação ao restaurar o veículo.");
    }
  }

  function openRemoteCommandDialog(type: "engineStop" | "engineResume", deviceId: number) {
    setRemoteCommandReason("");
    setRemoteCommandRequest({ type, deviceId });
  }

  async function sendRemoteCommand(
    type: "engineStop" | "engineResume",
    deviceId: number,
    reason: string,
  ) {
    if (!supabase || !deviceId) return;
    if (reason.trim().length < 3) {
      showFeedback("error", "Indique um motivo com pelo menos 3 caracteres.");
      return;
    }
    if (type === "engineStop") {
      const position = positionsByDevice.get(deviceId);
      const blockReason = getEngineStopBlockReasonForRole(accessRoleCode, position);
      if (blockReason) {
        showFeedback("error", `Bloqueio cancelado: ${blockReason}`);
        return;
      }
    }

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }

      const response = await fetch(`${baseUrl}/api/devices/${deviceId}/commands`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ type, confirmation: "CONFIRMAR", reason: reason.trim() }),
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "O Traccar não aceitou o comando"));
        return;
      }
      showFeedback(
        "info",
        type === "engineStop"
          ? "Pedido de bloqueio aceite pelo Traccar. Isto não confirma que o relé executou a ação; verifique o estado do veículo antes de qualquer procedimento."
          : "Pedido de retoma aceite pelo Traccar. Confirme o estado do veículo antes de o utilizar.",
      );
    } catch {
      showFeedback("error", "Falha de comunicação ao enviar o comando remoto.");
    }
  }

  async function confirmRemoteCommand() {
    if (!remoteCommandRequest) return;
    setRemoteCommandSaving(true);
    try {
      await sendRemoteCommand(
        remoteCommandRequest.type,
        remoteCommandRequest.deviceId,
        remoteCommandReason,
      );
    } finally {
      setRemoteCommandSaving(false);
      setRemoteCommandRequest(null);
      setRemoteCommandReason("");
    }
  }

  async function openTrip(trip: TripReport) {
    if (!trip.valid) {
      showFeedback("error", trip.issue || "Esta viagem contém dados inválidos e não pode ser aberta.");
      return;
    }
    const requestId = ++tripLoadRequestRef.current;
    setSelectedTrip(trip);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripStops([]);
    if (!supabase) return;

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }

      const params = reportRangeParams({
        deviceId: trip.deviceId,
        from: new Date(trip.startTime).toISOString(),
        to: new Date(trip.endTime).toISOString(),
      });
      const [routeResponse, stopsResponse] = await Promise.all([
        fetch(`${baseUrl}/api/reports/route?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }),
        fetch(`${baseUrl}/api/reports/stops?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }),
      ]);

      if (requestId !== tripLoadRequestRef.current) return;
      if (!routeResponse.ok) {
        showFeedback("error", await apiFailureMessage(routeResponse, "Não foi possível carregar o trajeto"));
        return;
      }
      if (!stopsResponse.ok) {
        showFeedback("error", await apiFailureMessage(stopsResponse, "Não foi possível carregar as paragens"));
        return;
      }

      const positions: unknown = await routeResponse.json();
      const playbackPoints = normalizePlaybackPoints(positions);
      setTripRoute(playbackPoints);
      setTripStops((await stopsResponse.json()) as TripStop[]);
      if (playbackPoints.length === 0) {
        showFeedback("info", "Não existem pontos de localização válidos para esta viagem.");
      }
    } catch (error) {
      if (requestId !== tripLoadRequestRef.current) return;
      setTripRoute([]);
      setTripStops([]);
      showFeedback(
        "error",
        error instanceof InvalidPlaybackPayloadError
          ? "O Traccar devolveu um formato de trajeto inválido."
          : "Falha de comunicação ao carregar o trajeto da viagem.",
      );
    }
  }

  useEffect(() => {
    if (activeSection === "trips" && tripPeriod === "custom") clearTripReport();
  }, [activeSection, tripPeriod]);

  useEffect(() => {
    const profileTripsVisible = Boolean(
      viewingVehicle &&
      vehicleProfileTab === "trips" &&
      hasAccess("trips.view"),
    );
    if (activeSection === "trips" && selectedTripDeviceIds.length === 0) {
      clearTripReport();
      return;
    }
    if (
      (activeSection === "trips" || profileTripsVisible) &&
      sessionReady &&
      tripPeriod !== "custom"
    ) {
      void loadTrips();
    }
  }, [
    activeSection,
    tripPeriod,
    selectedDeviceId,
    sessionReady,
    viewingVehicle?.id,
    vehicleProfileTab,
    tripVisibleDeviceIdsSignature,
    effectivePermissions,
  ]);

  useEffect(() => {
    const canViewTrips = accessRoleCode === "developer" ||
      effectivePermissions.includes("trips.view");
    const reportDeviceIds = overviewDeviceIdsSignature
      ? overviewDeviceIdsSignature.split(",").map(Number)
      : [];
    if (!supabase || !sessionReady || activeSection !== "overview") return;
    if (!canViewTrips || reportDeviceIds.length === 0) {
      setOverviewTrips([]);
      setOverviewTripsError("");
      setOverviewTripsLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    const loadOverviewReports = async () => {
      setOverviewTrips([]);
      setOverviewTripsError("");
      setOverviewTripsLoading(true);
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          setOverviewTripsError("A sessão ou a configuração da API está indisponível.");
          return;
        }

        const range = getMaputoDayRange();
        const reports: TripReport[] = [];
        for (let offset = 0; offset < reportDeviceIds.length; offset += 4) {
          const batch = reportDeviceIds.slice(offset, offset + 4);
          const batchReports = await Promise.all(batch.map(async (deviceId) => {
            const params = reportRangeParams({ deviceId, ...range });
            const response = await fetch(
              `${baseUrl}/api/reports/trips?${params.toString()}`,
              {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
                signal: controller.signal,
              },
            );
            if (!response.ok) {
              throw new Error(await apiFailureMessage(
                response,
                "Não foi possível carregar as viagens da frota",
              ));
            }
            try {
              return normalizeTripReports(await response.json());
            } catch {
              throw new Error("O relatório devolveu um formato de viagens inesperado.");
            }
          }));
          if (!active) return;
          reports.push(...batchReports.flat());
        }
        setOverviewTrips(reports);
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setOverviewTripsError(
            error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : "Não foi possível carregar as viagens da frota.",
          );
        }
      } finally {
        if (active) setOverviewTripsLoading(false);
      }
    };

    void loadOverviewReports();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    dataRefreshVersion,
    effectivePermissions,
    overviewDeviceIdsSignature,
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    const profileAlertsVisible = Boolean(
      viewingVehicle &&
      vehicleProfileTab === "alerts" &&
      hasAccess("alerts.view"),
    );
    const shouldLoadAlerts = activeSection === "alerts" ||
      (activeSection === "geofences" && hasAccess("alerts.view")) ||
      profileAlertsVisible ||
      (activeSection === "overview" &&
        (accessRoleCode === "developer" ||
          effectivePermissions.includes("alerts.view")));
    if (!supabase || !sessionReady || !shouldLoadAlerts) return;

    let active = true;
    const controller = new AbortController();
    const loadAlerts = async (): Promise<number[] | null> => {
      const mutation = alertMutationRef.current;
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return null;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          const message = "A sessão ou a configuração da API está indisponível.";
          setAlertsLoadError(message);
          if (activeSection === "alerts") showFeedback("error", message);
          return null;
        }
        const response = await fetch(`${baseUrl}/api/alerts`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return null;
        if (!response.ok) {
          setAlerts([]);
          const message = await apiFailureMessage(response, "Não foi possível carregar os alertas");
          setAlertsLoadError(message);
          if (activeSection === "alerts") showFeedback("error", message);
          return null;
        }
        const result = await response.json() as FleetAlert[];
        if (!active) return null;
        if (mutation !== alertMutationRef.current) {
          refreshQueue.refresh();
          return [];
        }
        setAlerts(result);
        setAlertsLoadError("");
        return result.map((alert) => alert.event_id);
      } catch {
        if (active && !controller.signal.aborted) {
          setAlerts([]);
          const message = "Falha de comunicação ao carregar os alertas.";
          setAlertsLoadError(message);
          if (activeSection === "alerts") showFeedback("error", message);
        }
        return null;
      } finally {
        if (active) setAlertsLoading(false);
      }
    };

    const refreshQueue = createLiveRefreshQueue(loadAlerts, () =>
      showFeedback("error", "Não foi possível confirmar os eventos recentes. Atualize a lista."),
    );
    alertLiveRefreshRef.current = refreshQueue.notify;
    setAlertsLoading(true);
    setAlertsLoadError("");
    refreshQueue.refresh();
    return () => {
      active = false;
      alertLiveRefreshRef.current = null;
      refreshQueue.stop();
      controller.abort();
    };
  }, [
    activeSection,
    accessRoleCode,
    alertsRefreshVersion,
    effectivePermissions,
    sessionReady,
    supabase,
    viewingVehicle?.id,
    vehicleProfileTab,
  ]);

  useEffect(() => {
    const adminOverview = activeSection === "overview" &&
      (accessRoleCode === "developer" ||
        (accessRoleCode === "owner" && effectivePermissions.includes("users.manage")));
    if (!supabase || !sessionReady ||
        (activeSection !== "users" && !adminOverview)) return;

    let active = true;
    const controller = new AbortController();
    const loadUsers = async () => {
      setUsersLoading(true);
      setUsersLoadError("");
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          const message = "A sessão ou a configuração da API está indisponível.";
          setUsersLoadError(message);
          if (activeSection === "users") showFeedback("error", message);
          return;
        }
        const response = await fetch(`${baseUrl}/api/access/users`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (!response.ok) {
          setFleetUsers([]);
          const message = await apiFailureMessage(response, "Não foi possível carregar os utilizadores");
          setUsersLoadError(message);
          if (activeSection === "users") showFeedback("error", message);
          return;
        }
        setFleetUsers((await response.json()) as FleetUser[]);

        if (activeSection !== "users" || (accessRoleCode !== "developer" && accessRoleCode !== "owner")) return;
        const [organizationsResponse, groupsResponse] = await Promise.all([
          fetch(`${baseUrl}/api/organizations`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: controller.signal,
          }),
          hasAccess("groups.view")
            ? fetch(`${baseUrl}/api/groups`, {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
                signal: controller.signal,
              })
            : Promise.resolve(null),
        ]);
        if (!active) return;
        if (organizationsResponse.ok) {
          setOrganizations((await organizationsResponse.json()) as Organization[]);
          setOrganizationsLoadError("");
        } else {
          setOrganizations([]);
          setOrganizationsLoadError("Não foi possível carregar as organizações.");
        }
        if (groupsResponse?.ok) {
          setVehicleGroups((await groupsResponse.json()) as VehicleGroup[]);
          setGroupsLoadError("");
        } else if (groupsResponse) {
          setVehicleGroups([]);
          setGroupsLoadError("Não foi possível carregar os grupos.");
        }
      } catch {
        if (active && !controller.signal.aborted) {
          setFleetUsers([]);
          const message = "Falha de comunicação ao carregar os utilizadores.";
          setUsersLoadError(message);
          if (activeSection === "users") showFeedback("error", message);
        }
      } finally {
        if (active) setUsersLoading(false);
      }
    };

    void loadUsers();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    effectivePermissions,
    organizationRefreshVersion,
    usersRefreshVersion,
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    if (!supabase || !sessionReady || !accessLoaded || accessRoleCode !== "developer") {
      setDeletionRequests([]);
      setDeletionRequestsError("");
      setDeletionRequestsLoading(false);
      return;
    }
    let active = true;
    let inFlight = false;
    const controller = new AbortController();
    const loadRequests = async () => {
      if (inFlight) return;
      inFlight = true;
      setDeletionRequestsLoading(true);
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) throw new Error("A sessão ou a configuração da API está indisponível.");
        const response = await fetch(`${baseUrl}/api/access/deletion-requests`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(await apiFailureMessage(response, "Não foi possível carregar os pedidos"));
        const result: unknown = await response.json();
        if (!Array.isArray(result) || !result.every(isDeletionRequest)) throw new Error("Resposta de pedidos inválida.");
        if (active) {
          setDeletionRequests(result);
          setDeletionRequestsError("");
        }
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setDeletionRequestsError(error instanceof TypeError
            ? "Falha de comunicação ao carregar pedidos."
            : error instanceof Error ? error.message : "Não foi possível carregar os pedidos.");
        }
      } finally {
        inFlight = false;
        if (active) setDeletionRequestsLoading(false);
      }
    };
    void loadRequests();
    const interval = window.setInterval(() => void loadRequests(), 15000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
    };
  }, [accessLoaded, accessRoleCode, deletionRequestsRefreshVersion, sessionReady, supabase]);

  useEffect(() => {
    if (!supabase ||
        !sessionReady ||
        activeSection !== "vehicles" ||
        vehicleTab !== "groups" ||
        (!hasAccess("groups.view") && !hasAccess("groups.create"))) return;

    let active = true;
    const controller = new AbortController();
    const loadGroups = async () => {
      setGroupsLoading(true);
      setGroupsLoadError("");
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          setGroupsLoadError("Não foi possível carregar os grupos. Verifique a ligação à plataforma.");
          return;
        }
        const requests: Promise<Response | null>[] = [
          hasAccess("groups.view")
            ? fetch(`${baseUrl}/api/groups`, {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
                signal: controller.signal,
              })
            : Promise.resolve(null),
          hasAccess("users.manage")
            ? fetch(`${baseUrl}/api/organizations`, {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
                signal: controller.signal,
              })
            : Promise.resolve(null),
        ];
        const [groupsResponse, organizationsResponse] = await Promise.all(requests);
        if (!active) return;
        if (groupsResponse?.ok) {
          setVehicleGroups((await groupsResponse.json()) as VehicleGroup[]);
        } else if (groupsResponse) {
          setVehicleGroups([]);
          setGroupsLoadError("Não foi possível carregar os grupos.");
        }
        if (organizationsResponse?.ok) {
          setOrganizations((await organizationsResponse.json()) as Organization[]);
          setOrganizationsLoadError("");
        } else if (organizationsResponse) {
          setOrganizations([]);
          setOrganizationsLoadError("Não foi possível carregar as organizações.");
        }
      } catch {
        if (active && !controller.signal.aborted) {
          setVehicleGroups([]);
          setGroupsLoadError("Não foi possível carregar os grupos. Tente novamente.");
        }
      } finally {
        if (active) setGroupsLoading(false);
      }
    };

    void loadGroups();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    effectivePermissions,
    groupsRefreshVersion,
    sessionReady,
    supabase,
    vehicleTab,
  ]);

  useEffect(() => {
    if (!supabase ||
        !sessionReady ||
        (activeSection !== "map" &&
          !(activeSection === "vehicles" && vehicleTab === "vehicles") &&
          !(activeSection === "alerts" && alertGroupFilterId !== "all")) ||
        !hasAccess("groups.view")) return;

    let active = true;
    const controller = new AbortController();
    const loadMapGroups = async () => {
      setGroupsLoading(true);
      setGroupsLoadError("");
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          setGroupsLoadError("Não foi possível carregar os grupos.");
          return;
        }
        const response = await fetch(`${baseUrl}/api/groups`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (!response.ok) {
          setVehicleGroups([]);
          setGroupsLoadError(
            await apiFailureMessage(response, "Não foi possível carregar os grupos"),
          );
          return;
        }
        setVehicleGroups((await response.json()) as VehicleGroup[]);
      } catch {
        if (active && !controller.signal.aborted) {
          setVehicleGroups([]);
          setGroupsLoadError("Não foi possível carregar os grupos. Tente novamente.");
        }
      } finally {
        if (active) setGroupsLoading(false);
      }
    };

    void loadMapGroups();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    alertGroupFilterId,
    activeSection,
    effectivePermissions,
    groupsRefreshVersion,
    sessionReady,
    supabase,
    vehicleTab,
  ]);

  useEffect(() => {
    if (!supabase ||
        !sessionReady ||
        activeSection !== "overview" ||
        (accessRoleCode !== "developer" && accessRoleCode !== "owner") ||
        !hasAccess("groups.view")) return;

    let active = true;
    const controller = new AbortController();
    const loadOverviewGroups = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) return;

        const response = await fetch(`${baseUrl}/api/groups`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (!response.ok) {
          setGroupsLoadError(
            await apiFailureMessage(response, "Não foi possível carregar os grupos"),
          );
          return;
        }
        setVehicleGroups((await response.json()) as VehicleGroup[]);
        setGroupsLoadError("");
      } catch {
        if (active && !controller.signal.aborted) {
          setGroupsLoadError("Não foi possível carregar os grupos. Tente novamente.");
        }
      }
    };

    void loadOverviewGroups();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    effectivePermissions,
    groupsRefreshVersion,
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    if (!supabase || !sessionReady || !accessLoaded) return;
    if (!hasAccess("alerts.view")) {
      setNotifications([]);
      setNotificationsLoading(false);
      setNotificationsLoadError("Não tens permissão para consultar notificações.");
      setNotificationChannels(null);
      setNotificationChannelsLoading(false);
      return;
    }

    let active = true;
    let channelsInFlight = false;
    const controller = new AbortController();
    const loadNotifications = async (): Promise<number[] | null> => {
      const mutation = notificationMutationRef.current;
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!active) return null;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (error || !token) throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
        if (!baseUrl) throw new Error("Configuração da API indisponível.");
        if (!channelsInFlight) {
          channelsInFlight = true;
          setNotificationChannelsLoading(true);
          void (async () => {
            try {
              const response = await fetch(`${baseUrl}/api/notifications/channels`, {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
                signal: controller.signal,
              });
              if (!response.ok) throw new Error("Canais de notificação indisponíveis.");
              const channels: unknown = await response.json();
              if (!isNotificationChannelConfig(channels)) throw new Error("Resposta de canais inválida.");
              if (active) setNotificationChannels(channels);
            } catch {
              if (active) setNotificationChannels(null);
            } finally {
              channelsInFlight = false;
              if (active) setNotificationChannelsLoading(false);
            }
          })();
        }
        try {
          const response = await fetch(`${baseUrl}/api/notifications`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: controller.signal,
          });
          if (response.status === 401) throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
          if (response.status === 403) throw new Error("Não tens permissão para consultar notificações.");
          if (response.status === 429) throw new Error("Demasiadas tentativas. Aguarde e tente novamente.");
          if (!response.ok) throw new Error(`Não foi possível carregar notificações (HTTP ${response.status}).`);
          const result: unknown = await response.json();
          if (!Array.isArray(result)) throw new Error("Resposta de notificações inválida.");
          if (active) {
            if (mutation !== notificationMutationRef.current) {
              refreshQueue.refresh();
              return [];
            }
            setNotifications(result as NotificationEntry[]);
            setNotificationsLoadError("");
          }
          return (result as NotificationEntry[]).flatMap((notification) =>
            notification.event_id === null ? [] : [notification.event_id],
          );
        } catch (cause) {
          if (active) {
            setNotifications([]);
            setNotificationsLoadError(cause instanceof TypeError
              ? "Falha de comunicação ao carregar notificações."
              : cause instanceof SyntaxError
                ? "Resposta de notificações inválida."
                : cause instanceof Error ? cause.message : "Não foi possível carregar notificações.");
          }
          return null;
        } finally {
          if (active) setNotificationsLoading(false);
        }
      } catch (cause) {
        if (active) {
          setNotifications([]);
          setNotificationsLoadError(cause instanceof TypeError
            ? "Falha de comunicação ao carregar notificações."
            : cause instanceof Error ? cause.message : "Não foi possível carregar notificações.");
          setNotificationsLoading(false);
          setNotificationChannels(null);
          setNotificationChannelsLoading(false);
        }
        return null;
      }
    };

    const refreshQueue = createLiveRefreshQueue(loadNotifications, () =>
      showFeedback("error", "Não foi possível confirmar os eventos recentes. Atualize a lista."),
    );
    notificationLiveRefreshRef.current = refreshQueue.notify;
    setNotificationsLoading(true);
    refreshQueue.refresh();
    const interval = window.setInterval(refreshQueue.refresh, 15000);
    return () => {
      active = false;
      notificationLiveRefreshRef.current = null;
      refreshQueue.stop();
      controller.abort();
      window.clearInterval(interval);
    };
  }, [
    accessLoaded,
    accessRoleCode,
    effectivePermissions,
    notificationsRefreshVersion,
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    if (!supabase || !sessionReady || activeSection !== "settings" || accessRoleCode !== "developer") return;

    let active = true;
    const controller = new AbortController();
    setSettingsProfile(null);
    setSettingsProfileError("");
    setSettingsProfileLoading(true);
    const loadProfile = async () => {
      try {
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!baseUrl) throw new Error("Configuração da API indisponível.");
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session?.access_token) {
          throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
        }
        const response = await fetch(`${baseUrl}/api/access/me/profile`, {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401) throw new Error("Sessão inválida ou expirada. Inicie sessão novamente.");
        if (response.status === 429) throw new Error("Demasiadas tentativas. Aguarde e tente novamente.");
        if (!response.ok) throw new Error(`Não foi possível carregar o perfil (HTTP ${response.status}).`);
        const profile: unknown = await response.json();
        if (!isOwnProfile(profile)) throw new Error("Resposta de perfil inválida.");
        if (active) setSettingsProfile(profile);
      } catch (cause) {
        if (active) setSettingsProfileError(
          cause instanceof TypeError
            ? "Falha de comunicação ao carregar o perfil."
            : cause instanceof SyntaxError
              ? "Resposta de perfil inválida."
              : cause instanceof Error ? cause.message : "Não foi possível carregar o perfil.",
        );
      } finally {
        if (active) setSettingsProfileLoading(false);
      }
    };
    void loadProfile();
    return () => {
      active = false;
      controller.abort();
    };
  }, [accessRoleCode, activeSection, platformSettingsRefreshVersion, profileRefreshVersion, sessionReady, supabase]);

  useEffect(() => {
    if (
      !supabase ||
      !sessionReady ||
      activeSection !== "settings" ||
      accessRoleCode !== "developer"
    ) return;

    let active = true;
    const controller = new AbortController();
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    setPlatformApiStatus("checking");
    setPlatformApiMessage("");
    setPlatformChannelsStatus("checking");
    setPlatformChannelsMessage("");
    setPlatformChannels(null);
    setPlatformIntegrationHealth({ traccar: "checking", database: "checking" });

    if (!baseUrl) {
      setPlatformApiStatus("unavailable");
      setPlatformApiMessage("A URL da API não está configurada no frontend.");
      setPlatformChannelsStatus("unavailable");
      setPlatformChannelsMessage("Não é possível consultar os canais sem a API.");
      setPlatformIntegrationHealth({
        traccar: "unconfigured",
        database: "unconfigured",
      });
      return () => {
        active = false;
        controller.abort();
      };
    }

    const checkApi = async () => {
      const response = await fetch(`${baseUrl}/health`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const health: unknown = await response.json();
      if (!isPlatformHealth(health)) throw new Error("Health response invalid.");
      return { healthy: response.ok, health };
    };

    const checkChannels = async () => {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session?.access_token) {
        throw new Error("Sessão autenticada indisponível.");
      }
      const response = await fetch(`${baseUrl}/api/notifications/channels`, {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Endpoint de canais indisponível.");
      const channels: unknown = await response.json();
      if (!isNotificationChannelConfig(channels)) {
        throw new Error("Resposta de canais inválida.");
      }
      return channels;
    };

    const checkPlatform = async () => {
      const [apiResult, channelsResult] = await Promise.allSettled([
        checkApi(),
        checkChannels(),
      ]);
      if (!active) return;

      if (apiResult.status === "fulfilled") {
        const { healthy, health } = apiResult.value;
        const toStatus = (status: PlatformHealth["checks"]["traccar"]) =>
          status === "ok"
            ? "available"
            : status === "failed"
              ? "unavailable"
              : "unconfigured";
        setPlatformApiStatus(healthy ? "available" : "unavailable");
        setPlatformApiMessage(
          healthy
            ? "A API respondeu e as integrações foram verificadas."
            : "A API respondeu com uma ou mais dependências indisponíveis.",
        );
        setPlatformIntegrationHealth({
          traccar: toStatus(health.checks.traccar),
          database: toStatus(health.checks.database),
        });
      } else {
        setPlatformApiStatus("unavailable");
        setPlatformApiMessage("Não foi possível verificar a API.");
        setPlatformIntegrationHealth({
          traccar: "unavailable",
          database: "unavailable",
        });
      }

      if (channelsResult.status === "fulfilled") {
        setPlatformChannelsStatus("available");
        setPlatformChannelsMessage("A configuração foi consultada; o envio não é testado.");
        setPlatformChannels(channelsResult.value);
      } else {
        setPlatformChannelsStatus("unavailable");
        setPlatformChannelsMessage("Não foi possível verificar a sessão.");
      }
    };

    void checkPlatform();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    platformSettingsRefreshVersion,
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    if (!supabase || !sessionReady || activeSection !== "geofences") return;

    const loadGeofences = async () => {
      setGeofencesLoading(true);
      setGeofenceLoadError("");
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          const message = "A sessão ou a configuração da API está indisponível.";
          setGeofenceLoadError(message);
          showFeedback("error", message);
          return;
        }
        const response = await fetch(`${baseUrl}/api/geofences`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (response.ok) setGeofences((await response.json()) as Geofence[]);
        else {
          const message = await apiFailureMessage(response, "Não foi possível carregar as geocercas");
          setGeofenceLoadError(message);
          showFeedback("error", message);
        }
      } catch {
        const message = "Falha de comunicação ao carregar as geocercas.";
        setGeofenceLoadError(message);
        showFeedback("error", message);
      } finally {
        setGeofencesLoading(false);
      }
    };
    void loadGeofences();
  }, [activeSection, geofenceRefreshVersion, sessionReady, supabase]);

  useEffect(() => {
    const adminOverview = activeSection === "overview" &&
      (accessRoleCode === "developer" || accessRoleCode === "owner") &&
      (accessRoleCode === "developer" || effectivePermissions.includes("audit.view"));
    const profileAuditVisible = Boolean(
      viewingVehicle &&
      vehicleProfileTab === "audit" &&
      (accessRoleCode === "developer" || accessRoleCode === "owner") &&
      hasAccess("audit.view"),
    );
    if (!supabase || !sessionReady ||
        (activeSection !== "audit" && !adminOverview && !profileAuditVisible)) return;

    let active = true;
    const controller = new AbortController();
    const loadAudit = async () => {
      setAuditLoading(true);
      setAuditLoadError("");
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          const message = "A sessão ou a configuração da API está indisponível.";
          setAuditLoadError(message);
          if (activeSection === "audit") showFeedback("error", message);
          return;
        }
        const params = new URLSearchParams({
          page: String(auditPage),
          pageSize: "50",
        });
        if (profileAuditVisible && viewingVehicle) {
          params.set("entity", "vehicle");
          params.set("entityId", String(viewingVehicle.id));
        } else if (auditEntityFilter !== "all") {
          params.set("entity", auditEntityFilter);
        }
        if (auditFrom) {
          params.set(
            "from",
            new Date(`${auditFrom}T00:00:00+02:00`).toISOString(),
          );
        }
        if (auditTo) {
          params.set(
            "to",
            new Date(`${auditTo}T23:59:59.999+02:00`).toISOString(),
          );
        }
        const response = await fetch(`${baseUrl}/api/audit?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (response.ok) {
          const result: unknown = await response.json();
          if (!result || typeof result !== "object" ||
              !Array.isArray((result as AuditResponse).entries)) {
            const message = "A plataforma devolveu dados de auditoria num formato inesperado.";
            setAuditEntries([]);
            setAuditTotal(0);
            setAuditTotalPages(0);
            setAuditLoadError(message);
            if (activeSection === "audit") showFeedback("error", message);
            return;
          }
          const auditResult = result as AuditResponse;
          setAuditEntries(auditResult.entries);
          setAuditTotal(auditResult.total);
          setAuditTotalPages(auditResult.totalPages);
        } else {
          setAuditEntries([]);
          setAuditTotal(0);
          setAuditTotalPages(0);
          const message = await apiFailureMessage(response, "Não foi possível carregar a auditoria");
          setAuditLoadError(message);
          if (activeSection === "audit") showFeedback("error", message);
        }
      } catch {
        if (active && !controller.signal.aborted) {
          setAuditEntries([]);
          setAuditTotal(0);
          setAuditTotalPages(0);
          const message = "Falha de comunicação ao carregar a auditoria.";
          setAuditLoadError(message);
          if (activeSection === "audit") showFeedback("error", message);
        }
      } finally {
        if (active) setAuditLoading(false);
      }
    };
    void loadAudit();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    activeSection,
    auditEntityFilter,
    auditFrom,
    auditPage,
    auditRefreshVersion,
    auditTo,
    effectivePermissions,
    viewingVehicle?.id,
    vehicleProfileTab,
    sessionReady,
    supabase,
  ]);

  const vehicleListSource = showDeletedVehicles && accessRoleCode === "developer"
    ? deletedVehicles
    : devices;
  const searchedDevices = vehicleListSource.filter((device) => {
    const matchesSearch = matchesSearchTerm(searchTerm, [
      device.name,
      accessRoleCode === "developer" ? device.uniqueId : null,
      device.category,
      device.plate,
      device.brand,
      device.model,
      device.ownerName,
    ]);
    return matchesSearch;
  });

  const vehicleListDevices = searchedDevices.filter((device) => {
    const state = getVehicleDisplayState(positionsByDevice.get(device.id), device);
    const matchesState = vehicleListStateFilter === "all" ||
      (vehicleListStateFilter === "offline"
        ? state === "offline" || state === "stale" || state === "unknown"
        : state === vehicleListStateFilter);
    const groups = vehicleGroups.filter((group) =>
      group.vehicle_group_members?.some((member) => member.traccar_device_id === device.id),
    );
    const matchesGroup = vehicleListGroupFilter === "all" ||
      groups.some((group) => group.id === vehicleListGroupFilter);
    const matchesCompleteness = !vehicleIncompleteOnly ||
      !device.plate || !device.ownerName;
    return matchesState && matchesGroup && matchesCompleteness;
  });
  const mapScopeDevices = mapGroupFilter === "all" ||
      !hasAccess("groups.view")
    ? devices
    : devices.filter((device) =>
        vehicleGroups.some((group) =>
          group.id === mapGroupFilter &&
          group.vehicle_group_members?.some(
            (member) => member.traccar_device_id === device.id,
          ),
        ),
      );
  const mapSearchTerm = mapSearch.trim().toLowerCase();
  const mapFilteredDevices = mapScopeDevices
    .filter((device) => {
      if (!mapSearchTerm) return true;
      return matchesSearchTerm(mapSearchTerm, [device.name, device.plate]);
    })
    .filter((device) => {
      const state = getVehicleDisplayState(positionsByDevice.get(device.id), device);
      const matchesState = vehicleStateFilter === "all" ||
        (vehicleStateFilter === "offline"
          ? state === "offline" || state === "stale" || state === "unknown"
          : state === vehicleStateFilter);
      const memberships = vehicleGroups.filter((group) =>
        group.vehicle_group_members?.some((member) => member.traccar_device_id === device.id),
      );
      const matchesGroup = mapGroupFilter === "all" ||
        memberships.some((group) => group.id === mapGroupFilter);
      return matchesState && matchesGroup;
    })
    .sort((left, right) => {
      const leftState = getVehicleDisplayState(positionsByDevice.get(left.id), left);
      const rightState = getVehicleDisplayState(positionsByDevice.get(right.id), right);
      if ((leftState === "moving") !== (rightState === "moving")) {
        return leftState === "moving" ? -1 : 1;
      }
      const leftTime = Date.parse(
        positionsByDevice.get(left.id)?.fixTime || left.lastUpdate || "",
      );
      const rightTime = Date.parse(
        positionsByDevice.get(right.id)?.fixTime || right.lastUpdate || "",
      );
      return (Number.isFinite(rightTime) ? rightTime : 0) -
        (Number.isFinite(leftTime) ? leftTime : 0);
    });
  const mapGroupSections = (() => {
    const assigned = new Set<number>();
    const sections = vehicleGroups
      .filter((group) => mapGroupFilter === "all" || group.id === mapGroupFilter)
      .map((group) => {
        const groupDevices = mapFilteredDevices.filter((device) =>
          (mapGroupFilter !== "all" || !assigned.has(device.id)) &&
          group.vehicle_group_members?.some(
            (member) => member.traccar_device_id === device.id,
          ),
        );
        groupDevices.forEach((device) => assigned.add(device.id));
        return { id: group.id, name: group.name, devices: groupDevices };
      })
      .filter((section) => section.devices.length > 0);
    const ungrouped = mapFilteredDevices.filter((device) => !assigned.has(device.id));
    if (ungrouped.length) sections.push({ id: "ungrouped", name: "Sem grupo", devices: ungrouped });
    return sections.length ? sections : [{ id: "all", name: "", devices: mapFilteredDevices }];
  })();
  const mapStateCounts = {
    moving: mapScopeDevices.filter((device) =>
      getVehicleDisplayState(positionsByDevice.get(device.id), device) === "moving",
    ).length,
    parked: mapScopeDevices.filter((device) =>
      getVehicleDisplayState(positionsByDevice.get(device.id), device) === "parked",
    ).length,
    idle: mapScopeDevices.filter((device) =>
      getVehicleDisplayState(positionsByDevice.get(device.id), device) === "idle",
    ).length,
    offline: mapScopeDevices.filter((device) => {
      const state = getVehicleDisplayState(positionsByDevice.get(device.id), device);
      return state === "offline" || state === "stale" || state === "unknown";
    }).length,
  };
  const mapStateLinkOptions = (state: DashboardVehicleState): DashboardMiniLinkOptions => ({
    section: "map",
    state,
    ...(mapGroupFilter !== "all" && hasAccess("groups.view")
      ? { groupId: mapGroupFilter }
      : {}),
  });
  const mapHasActiveFilter = vehicleStateFilter !== "all" ||
    mapGroupFilter !== "all" ||
    Boolean(mapSearchTerm);
  function focusMapVehicle(device: Device) {
    const position = positionsByDevice.get(device.id);
    setSelectedDeviceId(device.id);
    if (!position || !isValidCoordinates(position.latitude, position.longitude)) {
      showFeedback(
        "info",
        "Este veículo ainda não enviou uma posição GPS; não é possível focá-lo no mapa.",
      );
      return;
    }
    setMapFocusRequest((request) => request + 1);
  }

  function selectVehicleFromMapMarker(deviceId: number) {
    setSelectedDeviceId(deviceId);
    window.requestAnimationFrame(() => {
      mapVehicleCardRefs.current.get(deviceId)?.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
    });
  }

  const selectedDevice =
    devices.find((device) => device.id === selectedDeviceId) ||
    (accessRoleCode === "developer"
      ? deletedVehicles.find((device) => device.id === selectedDeviceId)
      : undefined) ||
    devices[0];

  useEffect(() => {
    if (
      !sessionReady ||
      activeSection !== "geofences" ||
      geofenceSelectionInitializedRef.current ||
      !selectedDevice
    ) return;
    const initialSelection = [selectedDevice.id];
    setGeofenceSelectedDeviceIds(initialSelection);
    setGeofenceDraftDeviceIds(initialSelection);
    geofenceSelectionInitializedRef.current = true;
  }, [activeSection, selectedDevice?.id, sessionReady]);

  function downloadTripReportCsv() {
    if (!hasAccess("trips.export") || tripsLoading || searchedTrips.length === 0) return;

    const reportDevice = devices.find((device) => device.id === tripReportSearchDeviceIds[0]);
    const csv = buildTripReportCsv({
      deviceName: reportDevice?.name || "Veículo",
      plate: reportDevice?.plate,
      vehicles: tripReportSearchDeviceIds.map((id) => {
        const device = devices.find((item) => item.id === id);
        return { id, name: device?.name || `Veículo ${id}`, plate: device?.plate, failed: searchedTripFailedIds.includes(id) };
      }),
      period: tripReportPeriodLabel,
      trips: searchedTrips,
      selectedTrip: selectedTrip && tripReportSearchDeviceIdSet.has(selectedTrip.deviceId)
        ? selectedTrip
        : null,
      stops: tripStops,
    });
    const blob = new Blob([`\uFEFF${csv}`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const vehicleFileName = (tripReportSearchDeviceIds.length > 1 ? "frota" : reportDevice?.name || "veiculo")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "veiculo";
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `relatorio-viagens-${vehicleFileName}-${todayDate}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function printTripReport() {
    if (!hasAccess("reports.export") || tripsLoading || searchedTrips.length === 0) return;
    window.print();
  }

  const selectedPosition = selectedDevice
    ? positionsByDevice.get(selectedDevice.id)
    : undefined;
  const commandDevice = remoteCommandRequest
    ? devices.find((device) => device.id === remoteCommandRequest.deviceId)
    : undefined;
  const commandPosition = remoteCommandRequest
    ? positionsByDevice.get(remoteCommandRequest.deviceId)
    : undefined;
  const commandIgnition = commandPosition?.attributes?.ignition;
  const canEditVehicleGroups =
    (accessRoleCode === "developer" || accessRoleCode === "owner") &&
    hasAccess("groups.edit");
  if (!sessionReady) {
    return (
      <main className="login-shell">
        <section className="login-card" aria-labelledby="login-title">
          <div className="login-card-brand" aria-label="AiConnect Fleet Tracking">
            <span className="login-card-brand-name">AiConnect</span>
            <span className="login-card-brand-divider" aria-hidden="true" />
            <span className="login-card-brand-product">FLEET TRACKING</span>
          </div>
          {recoveryMode ? (
            <>
              <div>
                <p className="eyebrow">RECUPERAR ACESSO</p>
                <h1 id="login-title">Recuperar senha</h1>
                <p className="muted">
                  Introduza o email da conta para receber instruções de recuperação.
                </p>
              </div>
              {recoverySent ? (
                <div className="login-recovery-success" role="status" aria-live="polite">
                  <p>
                    Se existir uma conta para este email, receberás instruções de recuperação.
                  </p>
                  <button
                    type="button"
                    className="login-text-button"
                    onClick={() => {
                      setRecoveryMode(false);
                      setRecoverySent(false);
                      setRecoveryError("");
                      setAuthError("");
                    }}
                  >
                    Voltar para iniciar sessão
                  </button>
                </div>
              ) : (
                <form onSubmit={sendPasswordRecovery}>
                  <div className="login-field-group">
                    <label htmlFor="recovery-email">Email</label>
                    <input
                      id="recovery-email"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="nome@empresa.co.mz"
                      autoComplete="email"
                      required
                      disabled={recoveryLoading}
                    />
                  </div>
                  {recoveryError && <p className="form-error" role="alert">{recoveryError}</p>}
                  <button
                    className="primary-button"
                    type="submit"
                    disabled={recoveryLoading}
                    aria-busy={recoveryLoading}
                  >
                    {recoveryLoading ? "A enviar instruções…" : "Enviar instruções"}
                  </button>
                  <button
                    type="button"
                    className="login-text-button login-recovery-back"
                    onClick={() => {
                      setRecoveryMode(false);
                      setRecoveryError("");
                      setAuthError("");
                    }}
                    disabled={recoveryLoading}
                  >
                    Voltar para iniciar sessão
                  </button>
                </form>
              )}
            </>
          ) : (
            <>
              <div>
                <p className="eyebrow">PLATAFORMA DE GESTÃO</p>
                <h1 id="login-title">Bem-vindo de volta</h1>
                <p className="muted">Entre para acompanhar a sua frota em tempo real.</p>
              </div>
              <form onSubmit={signIn}>
                <div className="login-field-group">
                  <label htmlFor="login-email">Email</label>
                  <input
                    id="login-email"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="nome@empresa.co.mz"
                    autoComplete="username"
                    required
                    disabled={authLoading}
                  />
                </div>
                <div className="login-password-group">
                  <div className="login-form-label-row">
                    <label htmlFor="login-password">Senha</label>
                    <button
                      type="button"
                      className="login-text-button"
                      onClick={() => {
                        setRecoveryMode(true);
                        setRecoveryError("");
                        setRecoverySent(false);
                        setAuthError("");
                      }}
                      disabled={authLoading}
                    >
                      Esqueceu a senha?
                    </button>
                  </div>
                  <div className="login-password-control">
                    <input
                      id="login-password"
                      type={passwordVisible ? "text" : "password"}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="Digite a sua senha"
                      autoComplete="current-password"
                      required
                      disabled={authLoading}
                    />
                    <button
                      type="button"
                      className="login-password-toggle"
                      aria-label={passwordVisible ? "Ocultar senha" : "Mostrar senha"}
                      aria-pressed={passwordVisible}
                      title={passwordVisible ? "Ocultar senha" : "Mostrar senha"}
                      onClick={() => setPasswordVisible((visible) => !visible)}
                      disabled={authLoading}
                    >
                      {passwordVisible
                        ? <EyeOff size={17} aria-hidden="true" />
                        : <Eye size={17} aria-hidden="true" />}
                    </button>
                  </div>
                </div>
                {authError && <p className="form-error" role="alert">{authError}</p>}
                <button
                  className="primary-button"
                  type="submit"
                  disabled={authLoading}
                  aria-busy={authLoading}
                >
                  {authLoading ? "A iniciar sessão…" : "Entrar"}
                </button>
              </form>
            </>
          )}
        </section>
      </main>
    );
  }

  const selectedPositionStatus = getLivePositionStatus(selectedPosition);
  const hasValidCoordinates = Boolean(
    selectedPosition &&
      isValidCoordinates(selectedPosition.latitude, selectedPosition.longitude),
  );
  const latitude = hasValidCoordinates && selectedPosition
    ? selectedPosition.latitude
    : -25.867148888888888;
  const longitude = hasValidCoordinates && selectedPosition
    ? selectedPosition.longitude
    : 32.5478;
  const isMoving = selectedPositionStatus === "moving";
  function renderVehicleQuickDetails(device: Device, compact = false) {
    const position = positionsByDevice.get(device.id);
    const state = getVehicleDisplayState(position, device);
    const positionTime = position?.fixTime || position?.deviceTime || undefined;
    const ageMs = positionTime ? Date.now() - Date.parse(positionTime) : NaN;
    const positionIsStale = !Number.isFinite(ageMs) ||
      ageMs < 0 ||
      ageMs > MAX_POSITION_AGE_MS;
    const speedKmh = position && !positionIsStale &&
        Number.isFinite(position.speed) && position.speed >= 0
      ? knotsToKilometersPerHour(position.speed)
      : null;
    const attributes = position?.attributes || {};
    const technicalFields: VehicleTechnicalField[] = [];
    const missingTechnicalFields: string[] = [];
    if (device.plate) technicalFields.push({ label: "Matrícula", value: device.plate });
    const makeModel = [device.brand, device.model].filter(Boolean).join(" ");
    if (makeModel) technicalFields.push({ label: "Marca / modelo", value: makeModel });

    if (hasAccess("sensitive.technical")) {
      if (position && Number.isFinite(position.speed) && position.speed >= 0) {
        technicalFields.push({
          label: "Velocidade GPS",
          value: `${knotsToKilometersPerHour(position.speed).toFixed(1)} km/h`,
        });
      } else {
        technicalFields.push({ label: "Velocidade GPS", value: "—" });
        missingTechnicalFields.push("velocidade GPS");
      }

      const rssiValue = attributes.rssi;
      if (typeof rssiValue === "number" || typeof rssiValue === "string") {
        technicalFields.push({ label: "Sinal", value: String(rssiValue) });
      } else {
        technicalFields.push({ label: "Sinal", value: "—" });
        missingTechnicalFields.push("sinal");
      }

      const ignitionValue = attributes.ignition;
      if (typeof ignitionValue === "boolean" || typeof ignitionValue === "string") {
        technicalFields.push({
          label: "Ignição",
          value: ignitionValue === true || ignitionValue === "true"
            ? "Ligada"
            : ignitionValue === false || ignitionValue === "false"
              ? "Desligada"
              : ignitionValue,
        });
      } else {
        technicalFields.push({ label: "Ignição", value: "—" });
        missingTechnicalFields.push("ignição");
      }

      const batteryValue = attributes.batteryLevel;
      if (typeof batteryValue === "number" && Number.isFinite(batteryValue)) {
        technicalFields.push({ label: "Bateria", value: `${batteryValue}%` });
      } else {
        technicalFields.push({ label: "Bateria", value: "—" });
        missingTechnicalFields.push("bateria");
      }

      const distanceValue = attributes.totalDistance;
      if (typeof distanceValue === "number" && Number.isFinite(distanceValue)) {
        technicalFields.push({
          label: "Distância total",
          value: `${(distanceValue / 1000).toFixed(2)} km`,
        });
      }

      if (accessRoleCode === "developer") {
        const satelliteValue = attributes.sat;
        if (typeof satelliteValue === "number" && Number.isFinite(satelliteValue)) {
          technicalFields.push({ label: "Satélites", value: String(satelliteValue) });
        }
        const motionValue = attributes.motion;
        if (typeof motionValue === "boolean" || typeof motionValue === "string") {
          technicalFields.push({
            label: "Flag de movimento",
            value: motionValue === true || motionValue === "true" ? "Em movimento" : "Parado",
          });
        }
      }
    }

    const warning = state === "stale" || (state === "parked" && positionIsStale)
      ? `Última posição recebida ${formatRelativeTime(positionTime).toLocaleLowerCase("pt-MZ")}; estes dados não representam o estado actual.`
      : state === "offline"
        ? positionTime
          ? `Sem sinal recente. Última posição ${formatRelativeTime(positionTime).toLocaleLowerCase("pt-MZ")}.`
          : "Este veículo nunca enviou uma posição GPS."
        : state === "unknown"
          ? "Não foi possível determinar o estado actual do veículo com os dados disponíveis."
          : null;

    return (
      <VehicleQuickDetails
        name={device.name}
        plate={device.plate}
        state={state}
        stateLabel={getVehicleDisplayStateLabel(state)}
        stateIcon={getVehicleStateIcon(state)}
        speedKmh={speedKmh}
        lastUpdate={positionTime ? formatRelativeTime(positionTime) : "—"}
        address={position?.address}
        warning={warning}
        technicalFields={technicalFields}
        missingTechnicalFields={
          hasAccess("sensitive.technical") ? missingTechnicalFields : []
        }
        onViewProfile={hasAccess("vehicles.view")
          ? () => openVehicleProfile(device)
          : undefined}
        compact={compact}
      />
    );
  }
  const mapMarkerVehicles = mapFilteredDevices.flatMap((device) => {
    const position = positionsByDevice.get(device.id);
    if (
      !position ||
      !isValidCoordinates(position.latitude, position.longitude)
    ) return [];
    return [{
      id: device.id,
      latitude: position.latitude,
      longitude: position.longitude,
      label: device.plate || device.name,
      course: position.course,
      state: getVehicleDisplayState(position, device),
      popup: renderVehicleQuickDetails(device, true),
    }];
  });
  const geofenceDraftArea = geofenceDraftMode === "circle"
    ? geofenceDraftCenter
      ? `CIRCLE (${geofenceDraftCenter[0].toFixed(6)},${geofenceDraftCenter[1].toFixed(6)},${geofenceDraftRadius})`
      : ""
    : polygonAreaWkt(geofenceDraftPoints);
  const geofenceDraftSummary = geofenceDraftMode === "circle"
    ? geofenceDraftCenter
      ? `Círculo · raio ${geofenceDraftRadius} m`
      : "Clique no mapa para definir o centro"
    : `${geofenceDraftPoints.length} ponto(s) · ${
        geofenceDraftPoints.length < 3
          ? `adicione mais ${3 - geofenceDraftPoints.length}`
          : "polígono fechado"
      }`;
  const geofenceSelectedDevices = devices.filter((device) =>
    geofenceSelectedDeviceIds.includes(device.id),
  );
  const geofenceSelectedSummary = geofenceSelectedDevices.length === 0
    ? "Seleccionar veículos"
    : geofenceSelectedDevices.length === 1
      ? geofenceSelectedDevices[0].plate || geofenceSelectedDevices[0].name
      : `${geofenceSelectedDevices.length} veículos seleccionados`;
  const profileVehicleState = selectedDevice
    ? getVehicleDisplayState(selectedPosition, selectedDevice)
    : "offline";
  const profilePositionTime = selectedPosition?.fixTime || selectedPosition?.deviceTime || "";
  const profilePositionAge = profilePositionTime
    ? Date.now() - Date.parse(profilePositionTime)
    : NaN;
  const profilePositionIsStale = !Number.isFinite(profilePositionAge) ||
    profilePositionAge < 0 ||
    profilePositionAge > MAX_POSITION_AGE_MS;
  const profilePositionSpeed = selectedPosition &&
      !profilePositionIsStale &&
      Number.isFinite(selectedPosition.speed) &&
      selectedPosition.speed >= 0
    ? knotsToKilometersPerHour(selectedPosition.speed)
    : null;
  const profilePositionWarning = profileVehicleState === "stale" ||
      (profileVehicleState === "parked" && profilePositionIsStale)
    ? `Última posição ${formatRelativeTime(profilePositionTime).toLocaleLowerCase("pt-MZ")}; estes dados podem não representar o estado actual.`
    : profileVehicleState === "offline"
      ? profilePositionTime
        ? `Última posição ${formatRelativeTime(profilePositionTime).toLocaleLowerCase("pt-MZ")}; o veículo está sem sinal recente.`
        : "Este veículo nunca enviou uma posição GPS."
      : profileVehicleState === "unknown"
        ? "Não foi possível determinar o estado actual do veículo com os dados disponíveis."
        : undefined;
  const profileTrips = selectedDevice
    ? trips.filter((trip) => trip.deviceId === selectedDevice.id)
    : [];
  const profileAlerts = selectedDevice
    ? alerts.filter((alert) => alert.device_id === selectedDevice.id)
    : [];
  const profileAuditEntries = auditEntries.map((entry) => ({
    action: getAuditActionLabel(entry.action),
    actor: entry.actor_display_name || "Conta removida",
    createdAt: entry.created_at,
  }));
  const profileShowAudit = (accessRoleCode === "developer" || accessRoleCode === "owner") &&
    hasAccess("audit.view");
  const profileShowTrips = hasAccess("trips.view");
  const profileShowAlerts = hasAccess("alerts.view");
  const pageTitle = activeSection === "overview"
    ? "Visão geral"
    : activeSection === "map"
      ? "Mapa"
      : activeSection === "vehicles"
        ? "Veículos"
        : activeSection === "trips"
          ? "Viagens"
          : activeSection === "alerts"
            ? "Alertas"
            : activeSection === "users"
              ? "Utilizadores"
              : activeSection === "geofences"
                ? "Geocercas"
                : activeSection === "audit"
                  ? "Auditoria"
                  : "Definições";
  const pageDescription = activeSection === "overview"
    ? "Resumo operacional da frota, viagens e alertas."
    : activeSection === "map"
      ? "Localização dos veículos a que tem acesso."
      : activeSection === "vehicles"
        ? "Cadastro e acompanhamento da frota autorizada."
        : activeSection === "trips"
          ? "Percursos e paragens no período seleccionado."
          : activeSection === "alerts"
            ? "Eventos dos veículos acessíveis à sua conta."
            : activeSection === "users"
              ? "Gestão de contas, organizações e acessos."
              : activeSection === "geofences"
                ? "Defina áreas e associe-as aos veículos autorizados."
                : activeSection === "audit"
                  ? "Histórico de acções dentro do seu âmbito de acesso."
                  : "Estado dos serviços da plataforma.";
  return (
    <div
      className="app-shell"
      onTouchStart={(event) => {
        sidebarTouchStartRef.current = event.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(event) => {
        const startX = sidebarTouchStartRef.current;
        const endX = event.changedTouches[0]?.clientX;
        sidebarTouchStartRef.current = null;
        if (
          startX === null ||
          endX === undefined ||
          !window.matchMedia("(max-width: 760px)").matches
        ) return;
        if (!sidebarOpen && startX <= 24 && endX - startX >= 80) {
          setSidebarOpen(true);
        } else if (sidebarOpen && startX <= 280 && startX - endX >= 80) {
          closeSidebar();
        }
      }}
    >
      <aside
        id="fleet-sidebar"
        className={`sidebar ${sidebarOpen ? "open" : ""}`}
        aria-label="Navegação principal"
      >
        <div className="sidebar-head">
          <div className="brand-logo">
            <img
              src="/aiconnect-logo.webp"
              alt="Ai Connect"
              className="brand-logo-image"
            />
          </div>
          <button
            type="button"
            className="icon-button close-sidebar"
            aria-label="Fechar menu"
            ref={closeSidebarButtonRef}
            onClick={closeSidebar}
          >
            <X size={18} />
          </button>
        </div>
        <nav>
          {(canOpenSection("overview") || hasAccess("map.view") || hasAccess("trips.view") || hasAccess("alerts.view")) && <span className="nav-section-title">Operação</span>}
          {canOpenSection("overview") && (
            <button
              className={`nav-item ${activeSection === "overview" ? "active" : ""}`}
              onClick={() => navigateToSection("overview")}
              aria-current={activeSection === "overview" ? "page" : undefined}
            >
              <LayoutDashboard size={18} />Visão geral
            </button>
          )}
          {hasAccess("map.view") && <button
            className={`nav-item ${activeSection === "map" ? "active" : ""}`}
            onClick={() => navigateToSection("map")}
            aria-current={activeSection === "map" ? "page" : undefined}
          >
            <MapIcon size={18} />Mapa
          </button>}
          {hasAccess("trips.view") && <button
            className={`nav-item ${activeSection === "trips" ? "active" : ""}`}
            onClick={() => navigateToSection("trips")}
            aria-current={activeSection === "trips" ? "page" : undefined}
          >
            <Route size={18} />Viagens
          </button>}
          {hasAccess("alerts.view") && <button
            className={`nav-item ${activeSection === "alerts" ? "active" : ""}`}
            onClick={() => navigateToSection("alerts")}
            aria-current={activeSection === "alerts" ? "page" : undefined}
          >
            <Bell size={18} />Alertas
          </button>}
          {(hasAccess("vehicles.view") || hasAccess("geofences.view")) && <span className="nav-section-title">Frota</span>}
          {hasAccess("vehicles.view") && <button
            className={`nav-item ${activeSection === "vehicles" ? "active" : ""}`}
            onClick={() => navigateToSection("vehicles")}
            aria-current={activeSection === "vehicles" ? "page" : undefined}
          >
            <Truck size={18} />Veículos
          </button>}
          {hasAccess("geofences.view") && <button
            className={`nav-item ${activeSection === "geofences" ? "active" : ""}`}
            aria-current={activeSection === "geofences" ? "page" : undefined}
            onClick={() => {
              setGeofenceMapCenter([latitude, longitude]);
              navigateToSection("geofences");
            }}
          >
            <Pentagon size={18} />Geocercas
          </button>}
          {(hasAccess("users.manage") || hasAccess("audit.view") || accessRoleCode === "developer") && <span className="nav-section-title">Administração</span>}
          {hasAccess("users.manage") && <button
            className={`nav-item ${activeSection === "users" && usersActiveTab === "users" ? "active" : ""}`}
            onClick={() => { navigateToSection("users"); setUsersActiveTab("users"); }}
            aria-current={activeSection === "users" && usersActiveTab === "users" ? "page" : undefined}
          >
            <Users size={18} />Utilizadores
          </button>}
          {hasAccess("users.manage") && (accessRoleCode === "developer" || accessRoleCode === "owner") && <button
            className={`nav-item ${activeSection === "users" && usersActiveTab === "organizations" ? "active" : ""}`}
            onClick={() => { navigateToSection("users"); setUsersActiveTab("organizations"); }}
            aria-current={activeSection === "users" && usersActiveTab === "organizations" ? "page" : undefined}
          >
            <Building2 size={18} />Organizações
          </button>}
          {hasAccess("audit.view") && (
            <button
              className={`nav-item ${activeSection === "audit" ? "active" : ""}`}
              onClick={() => navigateToSection("audit")}
              aria-current={activeSection === "audit" ? "page" : undefined}
            >
              <ScrollText size={18} />Auditoria
            </button>
          )}
          {accessRoleCode === "developer" && (
            <button
              className={`nav-item ${activeSection === "settings" ? "active" : ""}`}
              onClick={() => navigateToSection("settings")}
              aria-current={activeSection === "settings" ? "page" : undefined}
            >
              <Settings size={18} />Definições
            </button>
          )}
        </nav>
        <button className="logout-button" onClick={signOut}>
          <LogOut size={17} />Terminar sessão
        </button>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button
            type="button"
            className="icon-button menu-button"
            aria-label={sidebarOpen ? "Fechar menu" : "Abrir menu"}
            aria-expanded={sidebarOpen}
            aria-controls="fleet-sidebar"
            ref={menuButtonRef}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <Menu size={20} />
          </button>
          {!["overview", "audit", "geofences", "alerts", "map", "settings"].includes(activeSection) && (
            <label className="search-box">
              <Search size={17} aria-hidden="true" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label={activeSection === "trips"
                  ? "Pesquisar viagens"
                  : activeSection === "users"
                    ? usersActiveTab === "organizations"
                      ? "Pesquisar organizações"
                      : "Pesquisar utilizadores"
                    : "Pesquisar veículos"}
                placeholder={activeSection === "trips"
                  ? "Pesquisar viagens por veículo ou matrícula"
                  : activeSection === "users"
                    ? usersActiveTab === "organizations"
                      ? "Pesquisar organizações por nome, email ou contacto"
                      : "Pesquisar utilizadores por nome ou email"
                    : "Pesquisar veículos por nome ou matrícula"}
              />
            </label>
          )}
          <div className="notification-wrap" ref={notificationWrapRef}>
            <button
              type="button"
              className="icon-button notification-button"
              onClick={() => {
                setBrowserNotificationPermission("Notification" in window ? Notification.permission : "unsupported");
                setNotificationOpen((value) => !value);
              }}
              aria-label="Abrir notificações"
              aria-expanded={notificationOpen}
              aria-controls="notification-panel"
            >
              <Bell size={18} />
              {notifications.filter((notification) => notification.status === "unread").length + deletionRequests.length > 0 && (
                <span className="notification-count">
                  {notifications.filter((notification) => notification.status === "unread").length + deletionRequests.length}
                </span>
              )}
            </button>
            {notificationOpen && (
              <div id="notification-panel" className="notification-panel" role="region" aria-label="Notificações">
                <div className="notification-heading">
                  <strong>Notificações</strong>
                  <button type="button" onClick={() => void enableBrowserNotifications()}>
                    Ativar no navegador
                  </button>
                </div>
                <div className="notification-channels">
                  <span>App: {notificationChannelsLoading ? "A verificar" : !notificationChannels ? "Indisponível" : notificationChannels.inApp ? "Ativo" : "Indisponível"}</span>
                  <span>Navegador: {browserNotificationPermission === "granted" ? "Permitido" : browserNotificationPermission === "denied" ? "Bloqueado" : browserNotificationPermission === "default" ? "Por ativar" : "Indisponível"}</span>
                  <span>Email: {notificationChannelsLoading ? "A verificar" : !notificationChannels ? "Indisponível" : notificationChannels.email ? "Webhook configurado" : "Webhook não configurado"}</span>
                  <span>WhatsApp: {notificationChannelsLoading ? "A verificar" : !notificationChannels ? "Indisponível" : notificationChannels.whatsapp ? "Webhook configurado" : "Webhook não configurado"}</span>
                  <InfoTip label="Sobre os canais de notificação">
                    Email e WhatsApp dependem de webhooks configurados na API, não no perfil. A configuração não confirma a entrega. Notificações do navegador exigem permissão neste dispositivo.
                  </InfoTip>
                </div>
                {accessRoleCode === "developer" && (
                  <section className="deletion-request-list" aria-label="Pedidos de eliminação">
                    <strong>Pedidos de eliminação ({deletionRequests.length})</strong>
                    {deletionRequestsLoading && deletionRequests.length === 0 && !deletionRequestsError && (
                      <p role="status">A carregar pedidos…</p>
                    )}
                    {deletionRequestsError && (
                      <div role="alert">
                        <p>{deletionRequestsError}</p>
                        <button type="button" className="secondary-button" onClick={() => setDeletionRequestsRefreshVersion((version) => version + 1)}>
                          Tentar novamente
                        </button>
                      </div>
                    )}
                    {deletionRequests.map((request) => {
                      const requester = fleetUsers.find((user) => user.id === request.requested_by);
                      const target = fleetUsers.find((user) => user.id === request.target_user_id);
                      return (
                        <article className="deletion-request-card" key={request.id}>
                          <span>Pedido por: {requester?.displayName || requester?.email || request.requested_by}</span>
                          <span>Utilizador: {target?.displayName || target?.email || request.target_user_id}</span>
                          <span>Motivo: {request.reason}</span>
                          <div>
                            <button type="button" className="secondary-button" disabled={Boolean(reviewingRequestId)} onClick={() => void reviewDeletionRequest(request, "approve")}>
                              Confirmar eliminação
                            </button>
                            <button type="button" className="secondary-button" disabled={Boolean(reviewingRequestId)} onClick={() => void reviewDeletionRequest(request, "reject")}>
                              Rejeitar
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </section>
                )}
                {notificationsLoading ? (
                  <p className="notification-empty" role="status">A carregar notificações…</p>
                ) : notificationsLoadError ? (
                  <div className="notification-error">
                    <p role="alert">{notificationsLoadError}</p>
                    <button type="button" className="secondary-button" onClick={() => {
                      notificationWrapRef.current?.querySelector<HTMLButtonElement>(".notification-button")?.focus();
                      setNotificationsLoading(true);
                      setNotificationsRefreshVersion((version) => version + 1);
                    }}>Tentar novamente</button>
                  </div>
                ) : notifications.length === 0 ? (
                  <EmptyState
                    className="notification-empty-state"
                    compact
                    icon={<Bell size={20} />}
                    description="Sem notificações."
                    action={(
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void enableBrowserNotifications()}
                      >
                        Activar notificações
                      </button>
                    )}
                  />
                ) : notifications.slice(0, 8).map((notification) => (
                  <button
                    type="button"
                    className={`notification-item ${notification.status}`}
                    key={notification.id}
                    onClick={() => void markNotificationRead(notification.id)}
                  >
                    <strong>{notification.title}</strong>
                    <span>{notification.message}</span>
                    <small>{formatRelativeTime(notification.created_at)}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
          <AccountMenu
            name={profileName}
            role={profileRole}
            initials={getInitials(profileName)}
            onNameChange={setAccessRole}
            onProfileChange={() => setProfileRefreshVersion((version) => version + 1)}
          />
        </header>
        {accessBlockedReason && (
          <div className="access-blocked-banner" role="alert">
            {accessBlockedReason === "suspended"
              ? "Organização suspensa. Contacte o suporte."
              : accessBlockedReason === "invalid_hierarchy"
                ? "Hierarquia da organização inválida. Contacte o suporte."
                : "Organização sem plano. Contacte o suporte."}
          </div>
        )}

        <section className="content">
          <PageHeader
            title={pageTitle}
            description={pageDescription}
            status={(
              <RefreshStatus
                updatedAt={lastDataUpdatedAt}
                loading={dataRefreshing}
                error={Boolean(dataWarning)}
                errorMessage={dataWarning}
                onRefresh={() => setDataRefreshVersion((version) => version + 1)}
              />
            )}
            action={activeSection === "overview" &&
              canViewOverviewFleet &&
              (accessRoleCode === "developer" || accessRoleCode === "owner") &&
              hasAccess("groups.view") &&
              vehicleGroups.length > 0 ? (
              <label className="overview-group-filter">
                <span>Grupo</span>
                <select
                  aria-label="Filtrar visão geral por grupo"
                  value={overviewGroupFilterId}
                  onChange={(event) => setOverviewGroupFilterId(event.target.value)}
                >
                  <option value="all">Toda a frota</option>
                  {vehicleGroups.map((group) => (
                    <option key={group.id} value={group.id}>{group.name}</option>
                  ))}
                </select>
              </label>
            ) : activeSection === "trips" ? (
              <div className="trip-header-actions">
              <button type="button" className="secondary-button trip-summary-trigger"
                ref={tripSummaryTriggerRef} onClick={() => setTripSummaryOpen(true)}>
                Resumo
              </button>
              {(hasAccess("trips.export") || hasAccess("reports.export")) && (
              <details ref={tripExportRef} className="trip-export-actions">
                <summary className="primary-button"><Download size={16} aria-hidden="true" /> Exportar <ChevronDown size={16} aria-hidden="true" /></summary>
                <div className="trip-export-menu" aria-label="Exportar relatório">
                {tripsLoading ? <p>A carregar viagens…</p> : tripsLoadError ? (
                  <p>Relatório indisponível.</p>
                ) : searchedTrips.length === 0 ? <p>Sem viagens para exportar.</p> : null}
                {hasAccess("trips.export") && (
                  <button type="button" title="Descarregar relatório CSV"
                    disabled={tripsLoading || Boolean(tripsLoadError) || searchedTrips.length === 0}
                    onClick={() => {
                      if (tripExportRef.current) tripExportRef.current.open = false;
                      tripExportRef.current?.querySelector("summary")?.focus();
                      downloadTripReportCsv();
                    }}>
                    <Download size={14} aria-hidden="true" /> CSV
                  </button>
                )}
                {hasAccess("reports.export") && (
                  <button type="button" title="Imprimir ou guardar como PDF"
                    disabled={tripsLoading || Boolean(tripsLoadError) || searchedTrips.length === 0}
                    onClick={() => {
                      if (tripExportRef.current) tripExportRef.current.open = false;
                      tripExportRef.current?.querySelector("summary")?.focus();
                      printTripReport();
                    }}>
                    <Printer size={14} aria-hidden="true" /> PDF
                  </button>
                )}
                </div>
              </details>
              )}
              </div>
            ) : activeSection === "vehicles" && hasAccess("vehicles.create") ? (
              <button
                type="button"
                className="primary-button"
                onClick={openVehicleCreateDrawer}
              >
                Novo veículo
              </button>
            ) : activeSection === "users" && hasAccess("users.manage") &&
              (accessRoleCode === "developer" || accessRoleCode === "owner") &&
              (usersActiveTab !== "organizations" || accessRoleCode === "developer") ? (
              <>
                {usersActiveTab === "users" && effectivePermissions.includes("users.manage") && (
                  <button type="button" className="secondary-button" onClick={() => setRolePresetsOpen(true)}>
                    Permissões por Papel
                  </button>
                )}
                <button type="button" className="primary-button"
                  onClick={usersActiveTab === "organizations" ? () => setOrganizationCreateOpen(true) : openUserCreateDrawer}>
                  {usersActiveTab === "organizations" ? "Nova organização" : "Novo utilizador"}
                </button>
              </>
            ) : undefined}
          />

          {actionFeedback && (
            <div
              className={`action-feedback ${actionFeedback.kind}`}
              ref={actionFeedbackRef}
              role={actionFeedback.kind === "error" ? "alert" : "status"}
              aria-live={actionFeedback.kind === "error" ? "assertive" : "polite"}
            >
              <span>{actionFeedback.message}</span>
              <button
                type="button"
                aria-label="Fechar mensagem"
                onClick={() => setActionFeedback(null)}
              >
                <X size={16} />
              </button>
            </div>
          )}

          {activeSection === "overview" ? null : activeSection === "map" ? (
            <div className="metrics">
              <KpiCard
                icon={<Activity size={18} />}
                tone="moving"
                label="Em movimento"
                value={mapStateCounts.moving}
                note={(
                  <a
                    className="dashboard-mini-link status-moving"
                    {...getDashboardMiniLinkProps(mapStateLinkOptions("moving"))}
                  >
                    Ver no mapa
                  </a>
                )}
              />
              <KpiCard
                icon={<CircleGauge size={18} />}
                tone="parked"
                label="Parados"
                value={mapStateCounts.parked}
                note={(
                  <a
                    className="dashboard-mini-link status-parked"
                    {...getDashboardMiniLinkProps(mapStateLinkOptions("parked"))}
                  >
                    Ver no mapa
                  </a>
                )}
              />
              <KpiCard
                icon={<Clock3 size={18} />}
                tone="idle"
                label="Ociosos"
                value={mapStateCounts.idle}
                note={(
                  <a
                    className="dashboard-mini-link status-idle"
                    {...getDashboardMiniLinkProps(mapStateLinkOptions("idle"))}
                  >
                    Ver no mapa
                  </a>
                )}
              />
              <KpiCard
                icon={<WifiOff size={18} />}
                tone="unreliable"
                label="Offline / sem estado fiável"
                value={mapStateCounts.offline}
                note={(
                  <a
                    className="dashboard-mini-link status-unreliable"
                    {...getDashboardMiniLinkProps(mapStateLinkOptions("offline"))}
                  >
                    Ver veículos sem estado fiável
                  </a>
                )}
              />
            </div>
          ) : activeSection === "vehicles" ? (
            <div className="metrics">
              <KpiCard icon={<Navigation size={18} />} label="Veículos" value={devices.length} />
              <KpiCard
                icon={<Info size={18} />}
                tone="amber"
                label="Cadastro incompleto"
                value={devices.filter((device) => !device.plate || !device.ownerName).length}
                note={(
                  <a
                    className="vehicle-incomplete-link"
                    {...getDashboardMiniLinkProps({
                      section: "vehicles",
                      incomplete: true,
                    })}
                  >
                    Ver veículos a completar
                  </a>
                )}
              />
            </div>
          ) : activeSection === "trips" ? (
            <>
            <div className="trips-toolbar">
              <details ref={tripPickerRef} className="trip-device-picker" open={tripPickerOpen}
                onToggle={(event) => {
                  setTripPickerOpen(event.currentTarget.open);
                  if (event.currentTarget.open) setTripSelectionLimitWarning(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setTripPickerOpen(false);
                    event.currentTarget.querySelector("summary")?.focus();
                  }
                }}>
                <summary className="secondary-button">
                  Veículos selecionados ({selectedTripDeviceIds.length})
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="trip-device-menu">
                  <button type="button" className="secondary-button"
                    disabled={devices.length === 0}
                    onClick={() => {
                      setTripDeviceIds(devices.map((device) => device.id));
                      setTripSelectionLimitWarning(devices.length > 50);
                    }}>
                    Selecionar todos
                  </button>
                  <button type="button" className="secondary-button"
                    onClick={() => { setTripDeviceIds([]); setTripSelectionLimitWarning(false); }}>
                    Desselecionar todos
                  </button>
                  {tripSelectionLimitWarning && (
                    <p className="section-note" role="status">Limite: 50 veículos por relatório.</p>
                  )}
                  <div className="trip-device-options">
                    {devices.map((device) => (
                      <label className="geofence-vehicle-option" key={device.id}>
                        <input type="checkbox" checked={selectedTripDeviceSet.has(device.id)}
                          onChange={(event) => {
                            if (event.target.checked && selectedTripDeviceIds.length >= 50) {
                              setTripSelectionLimitWarning(true);
                              return;
                            }
                            setTripSelectionLimitWarning(false);
                            setTripDeviceIds(event.target.checked
                              ? [...selectedTripDeviceIds, device.id] : selectedTripDeviceIds.filter((id) => id !== device.id));
                          }} />
                        <span><strong>{device.plate || device.name}</strong></span>
                      </label>
                    ))}
                  </div>
                  <button type="button" className="primary-button" disabled={tripsLoading}
                    onClick={() => { setTripPickerOpen(false); void loadTrips(); }}>Aplicar veículos</button>
                </div>
              </details>
              <div className="period-tabs">
                <button className={tripPeriod === "today" ? "active" : ""}
                  onClick={() => { setTripPeriod("today"); replaceDashboardLocation({ section: "trips", period: "today" }); }}>
                  Hoje
                </button>
                {hasAccess("playback.view") && (unlimitedTripHistory || playbackMaxDays >= 7) && (
                  <button className={tripPeriod === "week" ? "active" : ""}
                    onClick={() => { setTripPeriod("week"); replaceDashboardLocation({ section: "trips" }); }}>7 dias</button>
                )}
                {hasAccess("playback.view") && (unlimitedTripHistory || playbackMaxDays >= tripMonthPlaybackDays) && (
                  <button className={tripPeriod === "month" ? "active" : ""}
                    onClick={() => { setTripPeriod("month"); replaceDashboardLocation({ section: "trips" }); }}>Mês</button>
                )}
                {hasAccess("playback.view") && (unlimitedTripHistory || playbackMaxDays > 0) && (
                  <button className={tripPeriod === "custom" ? "active" : ""}
                    onClick={() => { setTripPeriod("custom"); replaceDashboardLocation({ section: "trips" }); }}>Personalizado</button>
                )}
              </div>
              {tripPeriod === "custom" && (
                <div className="custom-period">
                  <label>De<input type="date" min={playbackMinDate || undefined} max={todayDate}
                    value={customFrom} onChange={(event) => setCustomFrom(event.target.value)} /></label>
                  <label>Até<input type="date" min={playbackMinDate || undefined} max={todayDate}
                    value={customTo} onChange={(event) => setCustomTo(event.target.value)} /></label>
                  <button type="button" className="apply-period" onClick={() => void loadTrips()}>Aplicar período</button>
                </div>
              )}
            </div>
            {tripSummaryOpen && createPortal(
              <Drawer open title="Resumo por veículo" closeLabel="Fechar resumo" className="trip-summary-modal"
                backdropClassName="trip-summary-backdrop"
                onClose={() => { setTripSummaryOpen(false); tripSummaryTriggerRef.current?.focus(); }}>
                <div className="trip-summary-content" ref={tripSummaryContentRef} tabIndex={-1}>
                  <p className="trip-summary-period">{tripReportPeriodLabel}</p>
                  {tripsLoading ? <p>A carregar resumo…</p> : tripsLoadError ? (
                    <p className="form-error" role="alert">{tripsLoadError}</p>
                  ) : tripReportSearchDeviceIds.length === 0 ? (
                    <p>Não há relatório carregado.</p>
                  ) : (
                    <ul className="trip-summary-list">
                      {tripReportSearchDeviceIds.map((id) => {
                        const device = devices.find((item) => item.id === id);
                        const summary = summarizeTripReports(searchedTrips.filter((trip) => trip.deviceId === id));
                        return (
                          <li key={id}>
                            <strong>{device?.name || `Veículo ${id}`}</strong>
                            {searchedTripFailedIds.includes(id) ? <span>Dados indisponíveis</span> : (
                              <span>{summary.validCount} viagens · {summary.distanceKm.toFixed(2)} km</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </Drawer>, document.body
            )}
            <div className="metrics trips-metrics">
              <KpiCard
                icon={<Activity size={18} />}
                label="Viagens"
                value={tripsLoading ? "Carregando" : tripSummary.validCount}
              />
              <KpiCard
                icon={<Navigation size={18} />}
                tone="green"
                label="Distância"
                value={`${tripSummary.distanceKm.toFixed(2)} km`}
              />
              <KpiCard
                icon={<Clock3 size={18} />}
                label="Tempo em movimento"
                value={tripsLoading ? "Carregando" : tripsLoadError || !tripReportSearchDeviceIds.length
                  ? "—" : formatDuration(Math.round(tripSummary.durationMs / 60000) * 60000)}
              />
              <KpiCard
                icon={<Clock3 size={18} />}
                label="Tempo parado"
                value={tripsLoading ? "Carregando" : tripStopDuration === null
                  ? "—" : formatDuration(Math.round(tripStopDuration / 60000) * 60000)}
                note={!tripsLoading && !tripsLoadError && tripReportSearchDeviceIds.length > 0 && tripStopDuration === null
                  ? "Dados incompletos" : undefined}
              />
              <KpiCard
                icon={<CircleGauge size={18} />}
                tone="amber"
                label={(
                  <>
                    Velocidade média
                    <InfoTip label="Sobre a velocidade média">
                      A média do período é calculada pela distância total dividida pela duração total das viagens válidas. As velocidades dos relatórios Traccar são convertidas de nós para km/h.
                    </InfoTip>
                  </>
                )}
                value={tripSummary.averageSpeedKmh === null
                  ? "—"
                  : `${tripSummary.averageSpeedKmh.toFixed(1)} km/h`}
              />
              <KpiCard
                icon={<ShieldCheck size={18} />}
                tone="navy"
                label={(
                  <>
                    Velocidade máxima
                    <InfoTip label="Sobre a velocidade máxima" alignRight>
                      Valor máximo informado pelo Traccar nas viagens válidas, convertido de nós para km/h.
                    </InfoTip>
                  </>
                )}
                value={tripSummary.maxSpeedKmh === null
                  ? "—"
                  : `${tripSummary.maxSpeedKmh.toFixed(1)} km/h`}
              />
            </div>
            </>
          ) : activeSection === "alerts" ? (
            <div className="metrics">
              <KpiCard
                icon={<CircleGauge size={18} />}
                label="Alertas abertos"
                value={alertsLoading ? "Carregando" : alertScopeAlerts.filter((alert) => alert.status === "open").length}
                note={(
                  <a
                    className="dashboard-mini-link"
                    {...getDashboardMiniLinkProps({
                      section: "alerts",
                      status: "open",
                      ...(alertGroupFilterId !== "all"
                        ? { groupId: alertGroupFilterId }
                        : {}),
                    })}
                  >
                    Ver alertas abertos
                  </a>
                )}
              />
              <KpiCard
                icon={<CircleGauge size={18} />}
                tone="amber"
                label="Velocidade / geocerca abertas"
                value={alertsLoading ? "Carregando" : alertsLoadError ? "—" : alertScopeAlerts.filter((alert) =>
                  alert.status === "open" &&
                  (getOverviewAlertCategory(alert) === "overspeed" || getOverviewAlertCategory(alert) === "geofence"),
                ).length}
              />
              <KpiCard
                icon={<ShieldCheck size={18} />}
                tone="green"
                label="Reconhecidos"
                value={alertsLoading ? "Carregando" : alertScopeAlerts.filter((alert) => alert.status === "acknowledged").length}
                note={(
                  <a
                    className="dashboard-mini-link"
                    {...getDashboardMiniLinkProps({
                      section: "alerts",
                      status: "acknowledged",
                      ...(alertGroupFilterId !== "all"
                        ? { groupId: alertGroupFilterId }
                        : {}),
                    })}
                  >
                    Ver reconhecidos
                  </a>
                )}
              />
              <KpiCard
                icon={<ShieldCheck size={18} />}
                tone="navy"
                label="Resolvidos"
                value={alertsLoading ? "Carregando" : alertScopeAlerts.filter((alert) => alert.status === "resolved").length}
                note={(
                  <a
                    className="dashboard-mini-link"
                    {...getDashboardMiniLinkProps({
                      section: "alerts",
                      status: "resolved",
                      ...(alertGroupFilterId !== "all"
                        ? { groupId: alertGroupFilterId }
                        : {}),
                    })}
                  >
                    Ver resolvidos
                  </a>
                )}
              />
            </div>
          ) : activeSection === "users" ? (
            <div className="metrics users-metrics">
              <KpiCard icon={<Users size={18} />} label="Utilizadores ativos" value={usersLoading ? "Carregando" : fleetUsers.filter((user) => !user.disabled).length || (accessLoaded ? 1 : 0)} />
              <KpiCard icon={<ShieldCheck size={18} />} tone="green" label="Perfis de permissão" value={permissionPresetOptions.length} />
              <KpiCard icon={<Navigation size={18} />} tone="amber" label="Veículos atribuídos" value={fleetUsers.length ? new Set(fleetUsers.flatMap((user) => user.deviceIds)).size : (accessLoaded ? accessDeviceIds.length : "Carregando")} />
            </div>
          ) : activeSection === "geofences" ? (
            <div className="metrics">
              <KpiCard icon={<MapPinned size={18} />} label="Geocercas" value={geofencesLoading ? "Carregando" : geofences.length} />
              <KpiCard icon={<ShieldCheck size={18} />} tone="green" label="Veículos permitidos" value={devices.length} />
              <KpiCard
                icon={<CircleGauge size={18} />}
                tone="amber"
                label="Com alertas"
                value={alertsLoading
                  ? "Carregando"
                  : alertsLoadError
                    ? "—"
                    : alerts.filter((alert) => /geofence/i.test(alert.type)).length}
                note={canOpenSection("alerts") ? (
                  <a
                    className="dashboard-mini-link"
                    {...getDashboardMiniLinkProps({
                      section: "alerts",
                      category: "geofence",
                    })}
                  >
                    Ver alertas de geocerca
                  </a>
                ) : undefined}
              />
              <KpiCard icon={<Activity size={18} />} tone="navy" label="Estado" value="Operacional" />
            </div>
          ) : null}

          {activeSection === "overview" ? (
            <div className="overview-dashboard">
              {hasAccess("map.view") && (
                <section className="overview-command-banner" aria-labelledby="overview-command-title">
                <div className="overview-command-copy">
                  <p className="overview-command-date">{maputoDateLabel}</p>
                  <h2 id="overview-command-title">Centro de Gestão de Frotas</h2>
                  <p>Posição da frota, viagens e alertas reais do sistema.</p>
                </div>
                <div className="overview-command-stats">
                  <div className="moving">
                    <strong>{dataWarning ? "—" : overviewFleetCounts.moving}</strong>
                    <span>Em movimento</span>
                  </div>
                  <div className="parked">
                    <strong>{dataWarning ? "—" : overviewFleetCounts.parked}</strong>
                    <span>Parados</span>
                  </div>
                  <div className="idle">
                    <strong>{dataWarning ? "—" : overviewFleetCounts.idle}</strong>
                    <span>Ociosos</span>
                  </div>
                  <div className="unreliable">
                    <strong>{dataWarning ? "—" : overviewFleetCounts.unavailable}</strong>
                    <span>Sem estado fiável</span>
                  </div>
                </div>
                </section>
              )}

              {canViewOverviewFleet && (
                <section className="overview-section" aria-labelledby="overview-fleet-heading">
                <div className="overview-section-heading">
                  <h2 id="overview-fleet-heading">Frota &amp; operação</h2>
                </div>
                <div className="overview-kpi-grid">
                  {(hasAccess("vehicles.view") || hasAccess("map.view")) && (
                    <KpiCard
                      variant="overview"
                      icon={<CarFront size={20} />}
                      label="Total de veículos"
                      value={dataWarning ? "—" : overviewFleetCounts.total}
                      note={dataWarning
                        ? "Dados indisponíveis"
                        : hasAccess("vehicles.view")
                          ? `${overviewFleetCounts.activeAssigned} ativos atribuídos · ${overviewScopeLabel}`
                          : `Contagem conforme acesso ao mapa · ${overviewScopeLabel}`}
                    />
                  )}
                  {hasAccess("map.view") && (
                    <KpiCard
                      variant="overview"
                      tone="moving"
                      icon={<Activity size={20} />}
                      label="Em movimento"
                      value={dataWarning ? "—" : overviewFleetCounts.moving}
                      note={dataWarning
                        ? "Dados indisponíveis"
                        : (
                          <>
                            {overviewFleetCounts.total
                              ? `${Math.round(overviewFleetCounts.moving / overviewFleetCounts.total * 100)}% do âmbito · `
                              : "Sem veículos visíveis · "}
                            <a
                              className="dashboard-mini-link status-moving"
                              {...getDashboardMiniLinkProps({
                                section: "map",
                                state: "moving",
                                ...(overviewGroupFilterId !== "all" &&
                                  hasAccess("groups.view")
                                  ? { groupId: overviewGroupFilterId }
                                  : {}),
                              })}
                            >
                              Ver no mapa
                            </a>
                          </>
                        )}
                    />
                  )}
                  {hasAccess("trips.view") && (
                    <KpiCard
                      variant="overview"
                      icon={<Route size={20} />}
                      label="Distância percorrida hoje"
                      value={overviewTripsLoading
                        ? "A carregar…"
                        : overviewTripsError || dataWarning
                          ? "—"
                          : `${overviewTripSummary.distanceKm.toFixed(2)} km`}
                      note={overviewTripsError
                        ? "Relatório indisponível"
                        : dataWarning
                          ? "Dados indisponíveis"
                          : overviewTripsLoading
                            ? "A actualizar o relatório"
                            : (
                              <>
                                <a
                                  className="dashboard-mini-link"
                                  {...getDashboardMiniLinkProps({
                                    section: "trips",
                                    period: "today",
                                  })}
                                >
                                  Ver viagens de hoje
                                </a>
                              </>
                            )}
                    />
                  )}
                  {hasAccess("map.view") && (
                    <KpiCard
                      variant="overview"
                      icon={<Clock3 size={20} />}
                      label="Última atualização"
                      value={!dataWarning && latestFleetPosition
                        ? formatRelativeTime(latestFleetPosition.fixTime)
                        : "—"}
                      note={dataWarning
                        ? "Dados indisponíveis"
                        : latestFleetPosition
                        ? `Posição GPS mais recente · ${overviewScopeLabel}`
                        : "Sem posição GPS recebida"}
                    />
                  )}
                </div>
                </section>
              )}

              {(hasAccess("map.view") || hasAccess("trips.view")) && (
                <section className="overview-section" aria-labelledby="overview-distribution-heading">
                  <div className="overview-section-heading">
                    <h2 id="overview-distribution-heading">Distribuição &amp; viagens</h2>
                  </div>
                  <div className={`overview-two-column ${
                    hasAccess("map.view") && hasAccess("trips.view")
                      ? ""
                      : "overview-two-column-single"
                  }`}>
                    {hasAccess("map.view") && (
                      <section className="overview-panel">
                        <header className="overview-panel-heading">
                          <div>
                            <p className="eyebrow" role="heading" aria-level={3}>ESTADO ATUAL</p>
                          </div>
                          <button
                            type="button"
                            className="overview-link"
                            onClick={() => navigateToSection("map")}
                          >
                            Ver mapa <ArrowRight size={14} aria-hidden="true" />
                          </button>
                        </header>
                        {dataWarning && <p className="overview-state-message error">{dataWarning}</p>}
                        <div className="overview-fleet-status">
                          <div
                            className="overview-donut"
                            style={{ background: overviewDonutGradient }}
                            role="img"
                            aria-label={dataWarning
                              ? "Estado da frota indisponível"
                              : `Estado de ${overviewFleetCounts.total} veículos: ${overviewFleetCounts.moving} em movimento, ${overviewFleetCounts.parked} parados, ${overviewFleetCounts.idle} ociosos e ${overviewFleetCounts.unavailable} sem estado fiável`}
                          >
                            <div className="overview-donut-center">
                              <strong>{dataWarning ? "—" : overviewFleetCounts.total}</strong>
                              <span>veículos</span>
                            </div>
                          </div>
                          <ul className="overview-status-legend">
                            {overviewStatusSegments.map((segment) => (
                              <li key={segment.label}>
                                <span
                                  className={`overview-status-dot ${segment.state === "offline" ? "unreliable" : segment.state}`}
                                  aria-hidden="true"
                                />
                                <a
                                  className={`dashboard-mini-link overview-status-link ${segment.state === "offline" ? "status-unreliable" : `status-${segment.state}`}`}
                                  aria-label={`Filtrar mapa: ${segment.label}`}
                                  {...getDashboardMiniLinkProps({
                                    section: "map",
                                    state: segment.state,
                                    ...(overviewGroupFilterId !== "all" &&
                                      hasAccess("groups.view")
                                      ? { groupId: overviewGroupFilterId }
                                      : {}),
                                  })}
                                >
                                  {segment.label}
                                </a>
                                <strong>{dataWarning ? "—" : segment.count}</strong>
                                <small>
                                  {dataWarning || overviewFleetCounts.total === 0
                                    ? "—"
                                    : `${Math.round(segment.count / overviewFleetCounts.total * 100)}%`}
                                </small>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </section>
                    )}

                    {hasAccess("trips.view") && (
                      overviewTripsLoading || overviewTripsError || recentOverviewTrips.length > 0 ? (
                        <section className="overview-panel">
                          <header className="overview-panel-heading">
                            <div>
                              <p className="eyebrow">HOJE · PT-MZ</p>
                              <h3>Viagens recentes</h3>
                            </div>
                            <button
                              type="button"
                              className="overview-link"
                              onClick={() => navigateToSection("trips")}
                            >
                              Ver viagens <ArrowRight size={14} aria-hidden="true" />
                            </button>
                          </header>
                          {overviewTripsLoading ? (
                            <p className="overview-state-message" role="status">A carregar viagens de hoje…</p>
                          ) : overviewTripsError ? (
                            <p className="overview-state-message error" role="alert">{overviewTripsError}</p>
                          ) : (
                            <ul className="overview-trip-list">
                              {recentOverviewTrips.map((trip) => {
                                const device = overviewDeviceById.get(trip.deviceId);
                                return (
                                  <li key={`${trip.deviceId}-${trip.startTime}-${trip.endTime}`}>
                                    <span className="overview-trip-icon"><Route size={16} aria-hidden="true" /></span>
                                    <span className="overview-trip-copy">
                                      <strong>{device?.plate || device?.name || "Veículo sem nome"}</strong>
                                      <small>
                                        {formatMaputoTime(trip.startTime)} – {formatMaputoTime(trip.endTime)}
                                      </small>
                                    </span>
                                    <strong className="overview-trip-distance">
                                      {trip.distanceMeters === null
                                        ? "—"
                                        : `${(trip.distanceMeters / 1000).toFixed(2)} km`}
                                    </strong>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </section>
                      ) : (
                        <div className="overview-empty-trip-strip" role="status">
                          <span><Route size={17} aria-hidden="true" />Sem viagens recentes em {overviewScopeLabel.toLowerCase()}.</span>
                          <button
                            type="button"
                            className="overview-link"
                            onClick={() => navigateToSection("trips")}
                          >
                            Ver viagens <ArrowRight size={14} aria-hidden="true" />
                          </button>
                        </div>
                      )
                    )}
                  </div>
                </section>
              )}

              {hasAccess("vehicles.view") && hasAccess("map.view") && (
                <section className="overview-section" aria-labelledby="overview-attention-heading">
                  <div className="overview-section-heading overview-section-heading-action">
                    <h2 className="overview-attention-heading" id="overview-attention-heading">
                      Precisam de atenção
                    </h2>
                    <button
                      type="button"
                      className="overview-link"
                      onClick={() => navigateToSection("vehicles")}
                    >
                      Ver veículos <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  </div>
                  {dataWarning ? (
                    <p className="overview-state-message error" role="alert">{dataWarning}</p>
                  ) : overviewAttentionVehicles.length === 0 ? (
                    <div className="overview-attention-empty" role="status">
                      <span><WifiOff size={17} aria-hidden="true" />Nenhum veículo offline neste âmbito.</span>
                      <button
                        type="button"
                        className="overview-link"
                        onClick={() => navigateToSection("map")}
                      >
                        Ver mapa <ArrowRight size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <ul className="overview-attention-list">
                      {overviewAttentionVehicles.slice(0, 6).map((vehicle) => (
                        <li key={vehicle.id}>
                          <span className="overview-attention-icon">
                            <WifiOff size={16} aria-hidden="true" />
                          </span>
                          <span>
                            <strong>{vehicle.plate || vehicle.name}</strong>
                            <small>
                              {vehicle.offlineDurationMs === null
                                ? "Sem sinal · nunca recebeu posição GPS"
                                : `Offline há ${formatOfflineDuration(vehicle.offlineDurationMs)} · última posição ${formatRelativeTime(vehicle.lastPositionAt || "")}`}
                            </small>
                          </span>
                          <button
                            type="button"
                            className="overview-link"
                            aria-label={`Ver ficha de ${vehicle.plate || vehicle.name}`}
                            onClick={() => {
                              const device = devices.find((item) => item.id === vehicle.id);
                              if (device) openVehicleProfile(device);
                            }}
                          >
                            Ver ficha <ArrowRight size={14} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {hasAccess("alerts.view") && (
                <section className="overview-section" aria-labelledby="overview-alerts-heading">
                  <div className="overview-section-heading overview-section-heading-action">
                    <h2 id="overview-alerts-heading">Alertas da frota</h2>
                    <button
                      type="button"
                      className="overview-link"
                      onClick={() => navigateToSection("alerts")}
                    >
                      Ver alertas <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  </div>
                  {alertsLoadError && (
                    <p className="overview-state-message error" role="alert">{alertsLoadError}</p>
                  )}
                  <div className="overview-alert-grid">
                    <article className="overview-alert-card critical">
                      <span><Gauge size={18} aria-hidden="true" /></span>
                      <div>
                        <strong>Excesso de velocidade</strong>
                        <small>
                          Abertos ·{" "}
                          <a
                            className="dashboard-mini-link"
                            {...getDashboardMiniLinkProps({
                              section: "alerts",
                              status: "open",
                              category: "overspeed",
                              ...(overviewGroupFilterId !== "all" &&
                                hasAccess("groups.view")
                                ? { groupId: overviewGroupFilterId }
                                : {}),
                            })}
                          >
                            Ver ocorrências
                          </a>
                        </small>
                      </div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.overspeed}</b>
                    </article>
                    <article className="overview-alert-card attention">
                      <span><Power size={18} aria-hidden="true" /></span>
                      <div>
                        <strong>Ignição (On/Off)</strong>
                        <small>
                          Abertos ·{" "}
                          <a
                            className="dashboard-mini-link"
                            {...getDashboardMiniLinkProps({
                              section: "alerts",
                              status: "open",
                              category: "ignition",
                              ...(overviewGroupFilterId !== "all" &&
                                hasAccess("groups.view")
                                ? { groupId: overviewGroupFilterId }
                                : {}),
                            })}
                          >
                            Ver ocorrências
                          </a>
                        </small>
                      </div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.ignition}</b>
                    </article>
                    <article className="overview-alert-card critical">
                      <span><BatteryWarning size={18} aria-hidden="true" /></span>
                      <div>
                        <strong>Bateria / desconexão</strong>
                        <small>
                          Abertos ·{" "}
                          <a
                            className="dashboard-mini-link"
                            {...getDashboardMiniLinkProps({
                              section: "alerts",
                              status: "open",
                              category: "batteryOrOffline",
                              ...(overviewGroupFilterId !== "all" &&
                                hasAccess("groups.view")
                                ? { groupId: overviewGroupFilterId }
                                : {}),
                            })}
                          >
                            Ver ocorrências
                          </a>
                        </small>
                      </div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.batteryOrOffline}</b>
                    </article>
                    <article className="overview-alert-card attention">
                      <span><MapPinned size={18} aria-hidden="true" /></span>
                      <div>
                        <strong>Geocercas</strong>
                        <small>
                          Abertos ·{" "}
                          <a
                            className="dashboard-mini-link"
                            {...getDashboardMiniLinkProps({
                              section: "alerts",
                              status: "open",
                              category: "geofence",
                              ...(overviewGroupFilterId !== "all" &&
                                hasAccess("groups.view")
                                ? { groupId: overviewGroupFilterId }
                                : {}),
                            })}
                          >
                            Ver ocorrências
                          </a>
                        </small>
                      </div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.geofence}</b>
                    </article>
                  </div>
                </section>
              )}

              {(accessRoleCode === "developer" || accessRoleCode === "owner") &&
                (hasAccess("users.manage") || hasAccess("audit.view")) && (
                  <section className="overview-section" aria-labelledby="overview-admin-heading">
                    <div className="overview-section-heading">
                      <h2 id="overview-admin-heading">Gestão &amp; auditoria</h2>
                    </div>
                    <div className="overview-two-column">
                      {hasAccess("users.manage") && (
                        <section className="overview-panel">
                          <header className="overview-panel-heading">
                            <div>
                              <p className="eyebrow">CONTAS DA ORGANIZAÇÃO</p>
                              <h3>Utilizadores &amp; acessos</h3>
                            </div>
                            <button
                              type="button"
                              className="overview-link"
                              onClick={() => navigateToSection("users")}
                            >
                              Gerir utilizadores <ArrowRight size={14} aria-hidden="true" />
                            </button>
                          </header>
                          {usersLoading ? (
                            <p className="overview-state-message" role="status">A carregar utilizadores…</p>
                          ) : usersLoadError ? (
                            <p className="overview-state-message error" role="alert">{usersLoadError}</p>
                          ) : (
                            <div className="overview-user-counts">
                              <div><strong>{fleetUsers.filter((user) => !user.disabled).length}</strong><span>Ativos</span></div>
                              <div><strong>{fleetUsers.filter((user) => user.disabled).length}</strong><span>Suspensos</span></div>
                            </div>
                          )}
                        </section>
                      )}
                      {hasAccess("audit.view") && (
                        <section className="overview-panel">
                          <header className="overview-panel-heading">
                            <div>
                              <p className="eyebrow">REGISTO ADMINISTRATIVO</p>
                              <h3>Últimas ações de auditoria</h3>
                            </div>
                            <button
                              type="button"
                              className="overview-link"
                              onClick={() => navigateToSection("audit")}
                            >
                              Ver auditoria <ArrowRight size={14} aria-hidden="true" />
                            </button>
                          </header>
                          {auditLoading ? (
                            <p className="overview-state-message" role="status">A carregar auditoria…</p>
                          ) : auditLoadError ? (
                            <p className="overview-state-message error" role="alert">{auditLoadError}</p>
                          ) : auditEntries.length === 0 ? (
                            <p className="overview-state-message">Ainda não há ações registadas.</p>
                          ) : (
                            <ul className="overview-audit-list">
                              {auditEntries.slice(0, 4).map((entry) => {
                                const vehicle = entry.entity_type === "vehicle"
                                  ? devices.find((device) => String(device.id) === entry.entity_id)
                                  : undefined;
                                const entityName = entry.entity_type === "vehicle"
                                  ? vehicle?.plate || vehicle?.name || "Veículo"
                                  : getAuditEntityLabel(entry.entity_type);
                                return (
                                  <li key={entry.id}>
                                    <span className="overview-audit-icon">
                                      <ShieldCheck size={15} aria-hidden="true" />
                                    </span>
                                    <span>
                                      <strong>{getAuditActionLabel(entry.action)}</strong>
                                      <small>
                                        {entry.actor_display_name || "Conta removida"} · {entityName}
                                      </small>
                                    </span>
                                    <time dateTime={entry.created_at}>
                                      {formatMaputoTime(entry.created_at)}
                                    </time>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </section>
                      )}
                    </div>
                  </section>
                )}
            </div>
          ) : activeSection === "vehicles" ? (
            <div className="vehicles-layout">
              <div className="section-tabs" role="tablist" aria-label="Secções de veículos">
                <button
                  type="button"
                  role="tab"
                  aria-selected={vehicleTab === "vehicles"}
                  className={vehicleTab === "vehicles" ? "active" : ""}
                  onClick={() => setVehicleTab("vehicles")}
                >
                  Veículos
                </button>
                {(hasAccess("groups.view") || hasAccess("groups.create")) && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={vehicleTab === "groups"}
                    className={vehicleTab === "groups" ? "active" : ""}
                    onClick={() => setVehicleTab("groups")}
                  >
                    Grupos
                  </button>
                )}
              </div>
              {vehicleTab === "vehicles" ? (
                <>
              <div className="vehicles-toolbar">
                <div>
                  <strong>{showDeletedVehicles ? "Veículos eliminados" : "Frota registada"}</strong>
                  <span>
                    {vehicleListDevices.length} de {vehicleListSource.length} veículo(s)
                  </span>
                </div>
                <div className="vehicle-list-filters">
                  {hasAccess("groups.view") && vehicleGroups.length > 0 && !showDeletedVehicles && (
                    <select
                      value={vehicleListGroupFilter}
                      onChange={(event) => setVehicleListGroupFilter(event.target.value)}
                      aria-label="Filtrar veículos por grupo"
                    >
                      <option value="all">Todos os grupos</option>
                      {vehicleGroups.map((group) => (
                        <option key={group.id} value={group.id}>{group.name}</option>
                      ))}
                    </select>
                  )}
                  {!showDeletedVehicles && (
                    <div className={`state-filter-control ${vehicleListStateFilter !== "all" ? vehicleListStateFilter : ""}`}>
                      {getVehicleStateIcon(vehicleListStateFilter)}
                      <select
                      value={vehicleListStateFilter}
                      onChange={(event) => {
                        const state = event.target.value;
                        if (state !== "all" && !isDashboardVehicleState(state)) {
                          return;
                        }
                        setVehicleListStateFilter(state);
                        replaceDashboardLocation({
                          section: "vehicles",
                          ...(state !== "all" ? { state } : {}),
                          ...(vehicleIncompleteOnly ? { incomplete: true } : {}),
                        });
                      }}
                      aria-label="Filtrar veículos por estado"
                    >
                      <option value="all">Todos os estados</option>
                      <option value="moving">Em movimento</option>
                      <option value="parked">Parado</option>
                      <option value="idle">Ocioso</option>
                      <option value="offline">Offline / sem dados actuais</option>
                      </select>
                    </div>
                  )}
                  {vehicleIncompleteOnly && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setVehicleIncompleteOnly(false);
                        replaceDashboardLocation({
                          section: "vehicles",
                          ...(vehicleListStateFilter !== "all"
                            ? { state: vehicleListStateFilter }
                            : {}),
                        });
                      }}
                    >
                      Limpar filtro de cadastro
                    </button>
                  )}
                  {accessRoleCode === "developer" && (
                    <button
                      type="button"
                      className="secondary-button"
                      aria-pressed={showDeletedVehicles}
                      onClick={() => setShowDeletedVehicles((show) => !show)}
                    >
                      {showDeletedVehicles ? "Ver frota activa" : `Eliminados (${deletedVehicles.length})`}
                    </button>
                  )}
                </div>
              </div>
              {vehicleListDevices.length === 0 ? (
                <EmptyState
                  icon={<Navigation size={28} />}
                  title={vehicleListSource.length > 0 && searchTerm
                    ? "Nenhum resultado encontrado"
                    : vehicleListSource.length > 0 ? "Sem resultados" : "Sem veículos"}
                  description={showDeletedVehicles
                    ? "Não existem veículos eliminados para apresentar."
                    : vehicleListSource.length
                      ? searchTerm && searchedDevices.length === 0
                        ? `Nenhum resultado encontrado para “${search.trim()}”.`
                        : "Nenhum veículo corresponde à pesquisa ou aos filtros."
                      : "Ainda não existem veículos disponíveis para apresentar."}
                  action={vehicleListSource.length ? (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setSearch("");
                        setVehicleStateFilter("all");
                        setVehicleListStateFilter("all");
                        setVehicleListGroupFilter("all");
                        setVehicleIncompleteOnly(false);
                      }}
                    >
                      Limpar filtros
                    </button>
                  ) : hasAccess("vehicles.create") ? (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={openVehicleCreateDrawer}
                    >
                      Novo veículo
                    </button>
                  ) : hasAccess("map.view") ? (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => navigateToSection("map")}
                    >
                      Ver mapa
                    </button>
                  ) : undefined}
                />
              ) : (
                <div className="vehicle-table">
                  {vehicleListDevices.map((device) => {
                    const position = positionsByDevice.get(device.id);
                    const state = getVehicleDisplayState(position, device);
                    return (
                    <article className={`vehicle-row${device.deletedAt ? " deleted" : ""}`} key={device.id}>
                      <div className="vehicle-row-icon">
                        <VehicleTypeIcon type={getVehicleType(device)} />
                      </div>
                      <div className="vehicle-row-main">
                        <strong>{device.name}</strong>
                        <span>{device.plate || "Matrícula não definida"}</span>
                      </div>
                      <div className="vehicle-row-field">
                        <span>Marca / modelo</span>
                        <strong>{[device.brand, device.model].filter(Boolean).join(" ") || "Não definido"}</strong>
                      </div>
                      {accessRoleCode === "developer" && (
                        <div className="vehicle-row-field">
                          <span>IMEI / ID Traccar</span>
                          <strong>{device.imei || device.uniqueId || "Não disponível"}</strong>
                        </div>
                      )}
                      <div className="vehicle-row-field">
                        <span>Proprietário</span>
                        <strong>{device.ownerName || "Não definido"}</strong>
                      </div>
                      <div className="vehicle-row-field vehicle-row-position">
                        <span>Última posição</span>
                        <strong>
                          {device.deletedAt
                            ? `Eliminado ${formatRelativeTime(device.deletedAt)}`
                            : position?.fixTime || device.lastUpdate
                              ? formatRelativeTime(position?.fixTime || device.lastUpdate)
                              : "Sem posição"}
                        </strong>
                        <small>
                          {device.deletedAt
                            ? "Registo preservado"
                            : getVehicleDisplayStateLabel(state)}
                        </small>
                      </div>
                      <div className="vehicle-row-actions">
                        <button
                          type="button"
                          className="vehicle-details-button"
                          onClick={() => openVehicleProfile(device)}
                        >
                          <Info size={14} aria-hidden="true" />
                          Ficha
                        </button>
                        {hasAccess("vehicles.edit") && (
                          <>
                            <button type="button" onClick={() => {
                              setVehicleEditError("");
                              setEditingVehicle(device);
                            }}>Editar</button>
                          </>
                        )}
                        {(hasAccess("engine.remote_command") || hasAccess("vehicles.edit")) && (
                          <>
                            <button
                              ref={(element) => {
                                if (element) vehicleActionTriggerRefs.current.set(device.id, element);
                                else vehicleActionTriggerRefs.current.delete(device.id);
                              }}
                              type="button"
                              className="vehicle-action-menu-trigger"
                              aria-label={`Mais acções para ${device.name}`}
                              aria-haspopup="menu"
                              aria-expanded={vehicleActionMenu?.deviceId === device.id}
                              aria-controls={`vehicle-action-menu-${device.id}`}
                              onClick={(event) =>
                                toggleVehicleActionMenu(device, event.currentTarget)
                              }
                            >
                              ⋯
                            </button>
                            {vehicleActionMenu?.deviceId === device.id &&
                              typeof document !== "undefined" &&
                              createPortal(
                                <div
                                  id={`vehicle-action-menu-${device.id}`}
                                  ref={vehicleActionMenuRef}
                                  className="vehicle-action-menu-popover"
                                  role="menu"
                                  aria-label={`Acções para ${device.name}`}
                                  style={{
                                    top: vehicleActionMenu.top,
                                    left: vehicleActionMenu.left,
                                  }}
                                >
                                  {!device.deletedAt && hasAccess("engine.remote_command") && (
                                    <>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setVehicleActionMenu(null);
                                          void openRemoteCommandDialog("engineStop", device.id);
                                        }}
                                      >
                                        Bloquear motor
                                      </button>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setVehicleActionMenu(null);
                                          void openRemoteCommandDialog("engineResume", device.id);
                                        }}
                                      >
                                        Retomar motor
                                      </button>
                                    </>
                                  )}
                                  {device.deletedAt && accessRoleCode === "developer" && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setVehicleActionMenu(null);
                                        void restoreVehicle(device.id);
                                      }}
                                    >
                                      Restaurar
                                    </button>
                                  )}
                                  {!device.deletedAt && hasAccess("vehicles.edit") && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="danger"
                                      onClick={() => {
                                        setVehicleActionMenu(null);
                                        void deleteVehicle(device.id);
                                      }}
                                    >
                                      Eliminar
                                    </button>
                                  )}
                                </div>,
                                document.body,
                              )}
                          </>
                        )}
                      </div>
                    </article>
                    );
                  })}
                </div>
              )}
                </>
              ) : (
                <div className="groups-management-layout">
                  {hasAccess("groups.create") && (
                    <form className="vehicle-form group-form" onSubmit={createVehicleGroup}>
                      <h2>Novo grupo</h2>
                      <label>
                        Organização
                        <select
                          name="groupOrganization"
                          required
                          value={groupCreateState.organizationId}
                          onChange={(event) => setGroupCreateState((current) => ({
                            ...current,
                            organizationId: event.target.value,
                            deviceIds: [],
                            error: "",
                          }))}
                        >
                          <option value="" disabled>Escolha uma organização</option>
                          {organizations.map((organization) => (
                            <option key={organization.id} value={organization.id}>
                              {organization.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Nome
                        <input
                          name="groupName"
                          required
                          minLength={2}
                          maxLength={100}
                          onChange={() => setGroupCreateState((current) => ({
                            ...current,
                            error: "",
                          }))}
                        />
                      </label>
                      <label className="group-description-field">
                        Descrição
                        <input
                          name="groupDescription"
                          maxLength={500}
                          onChange={() => setGroupCreateState((current) => ({
                            ...current,
                            error: "",
                          }))}
                        />
                      </label>
                      <fieldset className="group-device-picker">
                        <legend>Veículos da organização</legend>
                        {!groupCreateState.organizationId ? (
                          <p className="user-device-empty">Escolha uma organização primeiro.</p>
                        ) : getDevicesForGroupOrganization(
                          groupCreateState.organizationId,
                        ).length === 0 ? (
                          <p className="user-device-empty">Não há veículos nesta organização.</p>
                        ) : (
                          <div className="user-device-options">
                            {getDevicesForGroupOrganization(
                              groupCreateState.organizationId,
                            ).map((device) => (
                              <label className="user-device-option" key={device.id}>
                                <span>
                                  <strong>{device.name}</strong>
                                  {device.plate && <small>{device.plate}</small>}
                                </span>
                                <input
                                  type="checkbox"
                                  name="deviceIds"
                                  value={device.id}
                                  aria-label={`Selecionar ${device.plate || device.name}`}
                                  checked={groupCreateState.deviceIds.includes(device.id)}
                                  onChange={(event) => setGroupCreateState((current) => ({
                                    ...current,
                                    deviceIds: event.target.checked
                                      ? [...current.deviceIds, device.id]
                                      : current.deviceIds.filter((id) => id !== device.id),
                                    error: "",
                                  }))}
                                />
                              </label>
                            ))}
                          </div>
                        )}
                      </fieldset>
                      {organizationsLoadError && (
                        <p className="form-error">{organizationsLoadError}</p>
                      )}
                      {groupCreateState.error && (
                        <p className="form-error" role="alert">{groupCreateState.error}</p>
                      )}
                      <div className="vehicle-form-actions">
                        <button
                          type="submit"
                          className="primary-button"
                          disabled={!organizations.length || groupCreateState.saving}
                          aria-busy={groupCreateState.saving}
                        >
                          {groupCreateState.saving ? "A criar…" : "Criar grupo"}
                        </button>
                      </div>
                    </form>
                  )}
                  {hasAccess("groups.view") && (
                    <section className="groups-list" aria-labelledby="groups-list-title">
                      <div className="groups-list-heading">
                        <h2 id="groups-list-title">Grupos de veículos</h2>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => setGroupsRefreshVersion((version) => version + 1)}
                          disabled={groupsLoading}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          Atualizar
                        </button>
                      </div>
                      {groupsLoading ? (
                        <p className="section-note" role="status">A carregar grupos…</p>
                      ) : groupsLoadError ? (
                        <EmptyState
                          compact
                          icon={<Users size={24} />}
                          title="Não foi possível carregar grupos"
                          description={groupsLoadError}
                          action={(
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => setGroupsRefreshVersion((version) => version + 1)}
                            >
                              Tentar novamente
                            </button>
                          )}
                        />
                      ) : vehicleGroups.length === 0 ? (
                        <EmptyState
                          compact
                          icon={<Users size={24} />}
                          title="Sem grupos"
                          description="Ainda não existem grupos de veículos."
                          action={hasAccess("groups.create") ? (
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => {
                                document.querySelector<HTMLInputElement>(
                                  '.group-form input[name="groupName"]',
                                )?.focus();
                              }}
                            >
                              Criar primeiro grupo
                            </button>
                          ) : undefined}
                        />
                      ) : searchedVehicleGroups.length === 0 ? (
                        <SearchEmptyMessage term={search.trim()} />
                      ) : searchedVehicleGroups.map((group) => {
                        const organizationName = organizations.find(
                          (organization) => organization.id === group.organization_id,
                        )?.name || "Organização não disponível";
                        const groupDevices = getDevicesForGroupOrganization(
                          group.organization_id,
                        );
                        const members = group.vehicle_group_members || [];

                        return (
                          <article key={group.id}>
                            <div className="group-summary">
                              <strong>{group.name}</strong>
                              <span>{group.description || "Sem descrição"}</span>
                              <small>Organização: {organizationName}</small>
                            </div>
                            {canEditVehicleGroups && (
                              <div className="group-actions">
                                <button
                                  type="button"
                                  className="secondary-button"
                                  aria-label={`Editar grupo ${group.name}`}
                                  onClick={() => editingVehicleGroup?.id === group.id
                                    ? setEditingVehicleGroup(null)
                                    : startEditingVehicleGroup(group)}
                                >
                                  {editingVehicleGroup?.id === group.id ? "Fechar edição" : "Editar"}
                                </button>
                              </div>
                            )}
                            <ul
                              className="group-members-list"
                              aria-label={`Veículos em ${group.name}`}
                            >
                              {members.length ? members.map((member) => {
                                const device = devices.find(
                                  (candidate) => candidate.id === member.traccar_device_id,
                                );
                                return (
                                  <li key={member.traccar_device_id}>
                                    <strong>{device?.name || "Veículo sem detalhes disponíveis"}</strong>
                                    {device?.plate && <small>Matrícula: {device.plate}</small>}
                                  </li>
                                );
                              }) : (
                                <li className="group-members-empty">Sem veículos atribuídos.</li>
                              )}
                            </ul>
                            {editingVehicleGroup?.id === group.id && (
                              <form
                                className="vehicle-form group-edit-form"
                                onSubmit={updateVehicleGroup}
                              >
                                <label>
                                  Nome do grupo
                                  <input
                                    name="groupEditName"
                                    required
                                    minLength={2}
                                    maxLength={100}
                                    value={editingVehicleGroup.name}
                                    onChange={(event) => setEditingVehicleGroup((current) =>
                                      current ? {
                                        ...current,
                                        name: event.target.value,
                                        error: "",
                                      } : current,
                                    )}
                                  />
                                </label>
                                <label>
                                  Descrição do grupo
                                  <input
                                    name="groupEditDescription"
                                    maxLength={500}
                                    value={editingVehicleGroup.description}
                                    onChange={(event) => setEditingVehicleGroup((current) =>
                                      current ? {
                                        ...current,
                                        description: event.target.value,
                                        error: "",
                                      } : current,
                                    )}
                                  />
                                </label>
                                <fieldset className="group-device-picker">
                                  <legend>Veículos atribuídos</legend>
                                  {groupDevices.length ? (
                                    <div className="user-device-options">
                                      {groupDevices.map((device) => (
                                        <label className="user-device-option" key={device.id}>
                                          <span>
                                            <strong>{device.name}</strong>
                                            {device.plate && <small>{device.plate}</small>}
                                          </span>
                                          <input
                                            type="checkbox"
                                            name="deviceIds"
                                            value={device.id}
                                            aria-label={`Selecionar ${device.plate || device.name}`}
                                            checked={editingVehicleGroup.deviceIds.includes(device.id)}
                                            onChange={(event) => setEditingVehicleGroup((current) =>
                                              current ? {
                                                ...current,
                                                deviceIds: event.target.checked
                                                  ? [...current.deviceIds, device.id]
                                                  : current.deviceIds.filter(
                                                      (id) => id !== device.id,
                                                    ),
                                                error: "",
                                              } : current,
                                            )}
                                          />
                                        </label>
                                      ))}
                                    </div>
                                  ) : (
                                    <p className="user-device-empty">
                                      Não há veículos nesta organização.
                                    </p>
                                  )}
                                </fieldset>
                                {editingVehicleGroup.error && (
                                  <p className="form-error" role="alert">
                                    {editingVehicleGroup.error}
                                  </p>
                                )}
                                <div className="vehicle-form-actions">
                                  <button
                                    type="submit"
                                    className="primary-button"
                                    disabled={editingVehicleGroup.saving}
                                    aria-busy={editingVehicleGroup.saving}
                                  >
                                    {editingVehicleGroup.saving
                                      ? "A guardar…"
                                      : "Guardar alterações"}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    onClick={() => setEditingVehicleGroup(null)}
                                    disabled={editingVehicleGroup.saving}
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              </form>
                            )}
                          </article>
                        );
                      })}
                    </section>
                  )}
                </div>
              )}
            </div>
          ) : activeSection === "trips" ? (
            <div className="trips-layout">
              <aside className="trips-filters">
                <div className="trip-list">
                  {!tripsLoading && tripsLoadError && <p className="form-error" role="alert">{tripsLoadError}</p>}
                  {!tripsLoading && !tripsLoadError && searchedTripFailedIds.length > 0 && (
                    <p className="trip-data-warning" role="status">
                      Não foi possível obter viagens de: {searchedTripFailedIds.map((id) => devices.find((device) => device.id === id)?.name || `Veículo ${id}`).join(", ")}. Os totais são parciais.
                    </p>
                  )}
                  {tripsLoading && <p className="trip-empty">Carregando viagens…</p>}
                  {!tripsLoading && !tripsLoadError && tripReportDeviceIds.length > 0 &&
                    searchTerm && tripReportSearchDeviceIds.length === 0 && (
                    <SearchEmptyMessage term={search.trim()} />
                  )}
                  {!tripsLoading && !tripsLoadError && searchedTrips.length === 0 &&
                    searchedTripFailedIds.length === 0 &&
                    !(tripReportDeviceIds.length > 0 && searchTerm && tripReportSearchDeviceIds.length === 0) && (
                    <EmptyState
                      className="trip-empty-state"
                      compact
                      icon={<Route size={24} />}
                      title="Sem viagens neste período"
                      description="Escolha outro período ou tente carregar novamente."
                      action={(
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => void loadTrips()}
                        >
                          Tentar novamente
                        </button>
                      )}
                    />
                  )}
                  {!tripsLoading && tripSummary.invalidCount > 0 && (
                    <p className="trip-data-warning" role="status">
                      {tripSummary.invalidCount} viagem(ns) com dados inconsistentes foram excluídas dos totais.
                    </p>
                  )}
                  {!tripsLoading &&
                    searchedTrips.map((trip, index) => {
                      const time = new Date(trip.startTime);
                      const timeLabel = Number.isFinite(time.getTime())
                        ? new Intl.DateTimeFormat("pt-MZ", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          }).format(time)
                        : "Hora indisponível";
                      if (!trip.valid) {
                        return (
                          <article
                            key={`${trip.deviceId}-${trip.startTime}-${index}`}
                            className="trip-item trip-item-invalid"
                            aria-label="Viagem com dados inconsistentes"
                          >
                            <span className="trip-item-heading">
                              <strong>{timeLabel}</strong>
                              {tripReportSearchDeviceIds.length > 1 && <span>{devices.find((device) => device.id === trip.deviceId)?.name || `Veículo ${trip.deviceId}`}</span>}
                              <b>Dados inválidos</b>
                            </span>
                            <small>{trip.issue}</small>
                          </article>
                        );
                      }
                      return (
                        <button
                          type="button"
                          key={`${trip.deviceId}-${trip.startTime}-${index}`}
                          className={`trip-item ${selectedTrip === trip ? "selected" : ""}`}
                          onClick={() => void openTrip(trip)}
                        >
                          <span className="trip-item-heading">
                            <strong>{timeLabel}</strong>
                            {tripReportSearchDeviceIds.length > 1 && <span>{devices.find((device) => device.id === trip.deviceId)?.name || `Veículo ${trip.deviceId}`}</span>}
                            <b>{((trip.distanceMeters ?? 0) / 1000).toFixed(2)} km</b>
                          </span>
                          <small>
                            Média {trip.averageSpeedKmh?.toFixed(1) ?? "—"} km/h · Máx.{" "}
                            {trip.maxSpeedKmh?.toFixed(1) ?? "—"} km/h
                          </small>
                        </button>
                      );
                    })}
                </div>
              </aside>

              <section className="trip-map-panel">
                {selectedTrip ? (
                  <div className="selected-trip-details">
                    <div>
                      <span>Início</span>
                      <strong>{new Date(selectedTrip.startTime).toLocaleString("pt-MZ")}</strong>
                    </div>
                    <div>
                      <span>Fim</span>
                      <strong>{new Date(selectedTrip.endTime).toLocaleString("pt-MZ")}</strong>
                    </div>
                    <div>
                      <span>Distância</span>
                      <strong>{((selectedTrip.distanceMeters ?? 0) / 1000).toFixed(2)} km</strong>
                    </div>
                    <div>
                      <span>Velocidade média</span>
                      <strong>{selectedTrip.averageSpeedKmh?.toFixed(1) ?? "—"} km/h</strong>
                    </div>
                    <div>
                      <span>Velocidade máxima</span>
                      <strong>{selectedTrip.maxSpeedKmh?.toFixed(1) ?? "—"} km/h</strong>
                    </div>
                    <div>
                      <span>Paragens</span>
                      <strong>{tripStops.length}</strong>
                    </div>
                  </div>
                ) : (
                  <div className="trip-map-placeholder">
                    Selecione uma viagem para ver o trajeto no mapa
                  </div>
                )}
                {selectedTrip && tripStops.length > 0 && (
                  <div className="trip-stops-list">
                    {tripStops.map((stop, index) => {
                      const durationMinutes =
                        stop.duration !== undefined
                          ? Math.max(0, Math.round(stop.duration / 60000))
                          : Math.max(
                              0,
                              Math.round(
                                (new Date(stop.endTime).getTime() -
                                  new Date(stop.startTime).getTime()) /
                                  60000,
                              ),
                            );
                      return (
                        <article key={`${stop.startTime}-${index}`}>
                          <strong>Paragem {index + 1}</strong>
                          <span>
                            {new Date(stop.startTime).toLocaleTimeString("pt-MZ", {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                            {" — "}
                            {durationMinutes} min
                          </span>
                        </article>
                      );
                    })}
                  </div>
                )}
                {selectedTrip && (
                  <div className="trip-playback-controls" role="group" aria-label="Controles de reprodução do trajeto">
                    <button
                      type="button"
                      className="trip-playback-toggle"
                      aria-label={tripPlaybackPlaying ? "Pausar reprodução" : "Reproduzir trajeto"}
                      title={tripPlaybackPlaying ? "Pausar" : "Reproduzir"}
                      disabled={tripRoute.length < 2}
                      onClick={() => {
                        if (tripPlaybackPlaying) {
                          setTripPlaybackPlaying(false);
                        } else {
                          if (tripPlaybackIndex >= tripRoute.length - 1) {
                            setTripPlaybackIndex(0);
                          }
                          setTripPlaybackPlaying(true);
                        }
                      }}
                    >
                      {tripPlaybackPlaying ? <Pause size={16} /> : <Play size={16} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, tripRoute.length - 1)}
                      step={1}
                      value={Math.min(tripPlaybackIndex, Math.max(0, tripRoute.length - 1))}
                      aria-label="Posição da reprodução do trajeto"
                      disabled={tripRoute.length < 2}
                      onChange={(event) => setTripPlaybackIndex(Number(event.target.value))}
                    />
                    <div className="trip-playback-time">
                      <span>{tripVehicleLabel}</span>
                      <strong>
                        {tripPlaybackPoint
                          ? new Date(tripPlaybackPoint.fixTime).toLocaleTimeString("pt-MZ", {
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                            })
                          : "Sem pontos válidos"}
                      </strong>
                      <span>
                        {tripRoute.length
                          ? `${tripPlaybackIndex + 1} / ${tripRoute.length}`
                          : "Sem pontos"}
                      </span>
                    </div>
                    <select
                      aria-label="Velocidade da reprodução"
                      value={tripPlaybackSpeed}
                      disabled={tripRoute.length < 2}
                      onChange={(event) => setTripPlaybackSpeed(Number(event.target.value))}
                    >
                      <option value={0.5}>0,5×</option>
                      <option value={1}>1×</option>
                      <option value={2}>2×</option>
                    </select>
                    <button
                      type="button"
                      className="trip-playback-reset"
                      aria-label="Voltar ao início do trajeto"
                      title="Voltar ao início"
                      disabled={tripRoute.length < 2}
                      onClick={() => {
                        setTripPlaybackPlaying(false);
                        setTripPlaybackIndex(0);
                      }}
                    >
                      <RotateCcw size={15} />
                    </button>
                  </div>
                )}
                <TrackerMap
                  layerSelector
                  latitude={selectedTrip && tripPlaybackPoint
                    ? tripPlaybackPoint.latitude
                    : latitude}
                  longitude={selectedTrip && tripPlaybackPoint
                    ? tripPlaybackPoint.longitude
                    : longitude}
                  name={selectedTrip ? tripVehicleLabel : "Viagem"}
                  route={tripRouteCoordinates}
                  fitRoute={Boolean(selectedTrip)}
                  followPosition={!selectedTrip}
                  course={selectedTrip ? tripPlaybackPoint?.course : selectedPosition?.course}
                  state={selectedTrip
                    ? tripPlaybackPoint?.speed !== undefined && tripPlaybackPoint.speed > 0.5
                      ? "moving"
                      : "static"
                    : isMoving ? "moving" : "static"}
                  showVehicleMarker={Boolean(selectedTrip && tripPlaybackPoint)}
                />
              </section>
              {hasAccess("reports.export") && !tripsLoading && searchedTrips.length > 0 && (
                <section className="trip-print-report">
                  <table className="trip-print-page">
                    <thead aria-hidden="true"><tr><td /></tr></thead>
                    <tfoot aria-hidden="true"><tr><td /></tr></tfoot>
                    <tbody><tr><td>
                  <header>
                    <div>
                      <img src="/aiconnect-logo.webp" alt="Ai Connect" className="trip-print-logo" />
                      <h1>Relatório de viagens</h1>
                    </div>
                    <small>Gerado em {new Date().toLocaleString("pt-MZ")}</small>
                  </header>
                  {tripReportSearchDeviceIds.length === 1 && (
                    <p>
                      <strong>Veículo:</strong> {devices.find((device) => device.id === tripReportSearchDeviceIds[0])?.name || "Veículo"}
                      {devices.find((device) => device.id === tripReportSearchDeviceIds[0])?.plate ? ` · Matrícula ${devices.find((device) => device.id === tripReportSearchDeviceIds[0])?.plate}` : ""}
                    </p>
                  )}
                  <p><strong>Período:</strong> {tripReportPeriodLabel}</p>
                  {searchedTripFailedIds.length > 0 && <p className="trip-print-warning">Dados incompletos; os totais são parciais.</p>}
                  <div className="trip-print-summary">
                    <div><span>Viagens válidas</span><strong>{tripSummary.validCount}</strong></div>
                    <div><span>Viagens inválidas</span><strong>{tripSummary.invalidCount}</strong></div>
                    <div><span>Distância total</span><strong>{tripSummary.distanceKm.toFixed(2)} km</strong></div>
                    <div>
                      <span>Velocidade média</span>
                      <strong>
                        {tripSummary.averageSpeedKmh === null
                          ? "—"
                          : `${tripSummary.averageSpeedKmh.toFixed(1)} km/h`}
                      </strong>
                    </div>
                    <div>
                      <span>Velocidade máxima</span>
                      <strong>
                        {tripSummary.maxSpeedKmh === null
                          ? "—"
                          : `${tripSummary.maxSpeedKmh.toFixed(1)} km/h`}
                      </strong>
                    </div>
                  </div>
                  {tripReportSearchDeviceIds.length > 1 && (
                    <>
                      <h2>Resumo por veículo</h2>
                      <table>
                        <thead><tr><th>Veículo / Matrícula</th><th>Viagens válidas</th><th>Viagens inválidas</th><th>Distância</th><th>Estado</th></tr></thead>
                        <tbody>
                          {tripReportSearchDeviceIds.map((id) => {
                            const device = devices.find((item) => item.id === id);
                            const vehicleSummary = summarizeTripReports(searchedTrips.filter((trip) => trip.deviceId === id));
                            const failed = searchedTripFailedIds.includes(id);
                            return (
                              <tr key={id}>
                                <td>{device?.name || `Veículo ${id}`}{device?.plate ? ` · ${device.plate}` : ""}</td>
                                <td>{failed ? "—" : vehicleSummary.validCount}</td>
                                <td>{failed ? "—" : vehicleSummary.invalidCount}</td>
                                <td>{failed ? "—" : `${vehicleSummary.distanceKm.toFixed(2)} km`}</td>
                                <td>{failed ? "Dados indisponíveis" : "Disponível"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </>
                  )}
                  <h2>Viagens do período</h2>
                  <ResponsiveTable label="Relatório de viagens">
                    <table>
                      <thead>
                        <tr>
                          <th>Veículo / Matrícula</th>
                          <th>Início</th>
                          <th>Fim</th>
                          <th>Duração</th>
                          <th>Distância</th>
                          <th>Média</th>
                          <th>Máxima</th>
                          <th>Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {searchedTrips.map((trip, index) => (
                          <tr key={`${trip.deviceId}-${trip.startTime}-${index}`}>
                            <td>
                              {devices.find((device) => device.id === trip.deviceId)?.name || `Veículo ${trip.deviceId}`}
                              {devices.find((device) => device.id === trip.deviceId)?.plate ? ` · ${devices.find((device) => device.id === trip.deviceId)?.plate}` : ""}
                            </td>
                            <td>{formatReportDateTime(trip.startTime)}</td>
                            <td>{formatReportDateTime(trip.endTime)}</td>
                            <td>
                              {trip.valid && trip.durationMs !== null
                                ? `${(trip.durationMs / 60_000).toFixed(0)} min`
                                : "—"}
                            </td>
                            <td>
                              {trip.valid && trip.distanceMeters !== null
                                ? `${(trip.distanceMeters / 1000).toFixed(2)} km`
                                : "—"}
                            </td>
                            <td>
                              {trip.valid && trip.averageSpeedKmh !== null
                                ? `${trip.averageSpeedKmh.toFixed(1)} km/h`
                                : "—"}
                            </td>
                            <td>
                              {trip.valid && trip.maxSpeedKmh !== null
                                ? `${trip.maxSpeedKmh.toFixed(1)} km/h`
                                : "—"}
                            </td>
                            <td>{trip.valid ? "Válida" : `Inválida: ${trip.issue || "dados inconsistentes"}`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </ResponsiveTable>
                  {selectedTrip && (
                    <>
                      <h2>Paragens da viagem de {devices.find((device) => device.id === selectedTrip.deviceId)?.name || `Veículo ${selectedTrip.deviceId}`} · {formatReportDateTime(selectedTrip.startTime)}</h2>
                      {tripStops.length > 0 ? (
                        <ResponsiveTable label="Paragens da viagem">
                          <table>
                            <thead>
                              <tr><th>Início</th><th>Fim</th><th>Duração</th></tr>
                            </thead>
                            <tbody>
                              {tripStops.map((stop, index) => {
                                const durationMs = typeof stop.duration === "number" &&
                                    Number.isFinite(stop.duration)
                                  ? stop.duration
                                  : Date.parse(stop.endTime) - Date.parse(stop.startTime);
                                const durationMinutes = Number.isFinite(durationMs) && durationMs >= 0
                                  ? Math.round(durationMs / 60_000)
                                  : null;
                                return (
                                  <tr key={`${stop.startTime}-${index}`}>
                                    <td>{formatReportDateTime(stop.startTime)}</td>
                                    <td>{formatReportDateTime(stop.endTime)}</td>
                                    <td>{durationMinutes === null ? "—" : `${durationMinutes} min`}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </ResponsiveTable>
                      ) : (
                        <p>Sem paragens registadas para esta viagem.</p>
                      )}
                    </>
                  )}
                  <footer>
                    Dados de viagens fornecidos pelo Traccar. Os totais excluem viagens inválidas.
                  </footer>
                    </td></tr></tbody>
                  </table>
                </section>
              )}
            </div>
          ) : activeSection === "alerts" ? (
            <div
              className={`alert-layout ${
                alertWorkspaceTab === "rules"
                  ? "rules-active"
                  : ""
              }`}
            >
              <div className="section-tabs" role="tablist" aria-label="Área de alertas">
                <button
                  type="button"
                  role="tab"
                  aria-selected={alertWorkspaceTab === "events"}
                  className={alertWorkspaceTab === "events" ? "active" : ""}
                  onClick={() => setAlertWorkspaceTab("events")}
                >
                  Ocorrências
                </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={alertWorkspaceTab === "rules"}
                    className={alertWorkspaceTab === "rules" ? "active" : ""}
                    onClick={() => setAlertWorkspaceTab("rules")}
                  >
                    Limite de velocidade
                  </button>
              </div>
              {alertWorkspaceTab === "rules" && (
                <section className="speed-rule-workspace" aria-labelledby="speed-rule-heading">
                  <header className="speed-rule-header">
                    <div>
                      <h2 id="speed-rule-heading">Limites de velocidade</h2>
                      <p>Limite individual entre 1 e 300 km/h. Outros limites do Traccar podem aplicar-se.</p>
                      {!canManageVehicleSpeedRules() && <p>Modo apenas leitura: sem permissão para alterar limites.</p>}
                    </div>
                    {canManageVehicleSpeedRules() && hasAccess("vehicles.view") && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={devices.every((device) => device.deletedAt)}
                      onClick={() => openSpeedRuleForm()}
                    >
                      Configurar limite
                    </button>
                    )}
                  </header>
                  {speedRuleFeedback && (
                    <p
                      className={`speed-rule-feedback ${speedRuleFeedback.kind}`}
                      role={speedRuleFeedback.kind === "error" ? "alert" : "status"}
                      aria-live="polite"
                    >
                      {speedRuleFeedback.message}
                    </p>
                  )}
                  {hasAccess("vehicles.view") && dataWarning && devices.length > 0 && (
                    <p role="alert">{dataWarning} Os limites apresentados podem estar desatualizados.</p>
                  )}
                  {speedRuleFormOpen && canManageVehicleSpeedRules() && hasAccess("vehicles.view") && (
                    <form
                      className="speed-rule-form"
                      onInvalid={(event) => {
                        const message = formValidationMessage(event);
                        if (message) setSpeedRuleFeedback({ kind: "error", message });
                      }}
                      onSubmit={(event) => {
                        event.preventDefault();
                        void saveSpeedLimitRule();
                      }}
                    >
                      <p className="required-legend">* Campo obrigatório</p>
                      <label>
                        Veículo *
                        <select
                          name="deviceId"
                          value={speedRuleDeviceId}
                          onChange={(event) => {
                            const nextDeviceId = event.target.value;
                            const nextDevice = devices.find(
                              (device) => String(device.id) === nextDeviceId,
                            );
                            setSpeedRuleDeviceId(nextDeviceId);
                            setSpeedRuleValue(
                              nextDevice?.speedLimitKmh == null
                                ? ""
                                : String(nextDevice.speedLimitKmh),
                            );
                            setSpeedRuleFeedback(null);
                          }}
                          required
                        >
                          <option value="">Seleccione um veículo</option>
                          {devices.filter((device) => !device.deletedAt).map((device) => (
                            <option key={device.id} value={device.id}>
                              {device.plate || device.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Limite de velocidade em km/h
                        <input
                          name="speedLimit"
                          type="number"
                          min={1}
                          max={300}
                          step={1}
                          value={speedRuleValue}
                          onChange={(event) => setSpeedRuleValue(event.target.value)}
                          placeholder="Sem limite configurado"
                        />
                        <small>Deixe vazio para remover o limite individual.</small>
                      </label>
                      <div className="speed-rule-form-actions">
                        {devices.find((device) =>
                          String(device.id) === speedRuleDeviceId,
                        )?.speedLimitKmh != null && (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={speedRuleSaving}
                            onClick={() => void saveSpeedLimitRule(true)}
                          >
                            Remover limite
                          </button>
                        )}
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={speedRuleSaving}
                          onClick={() => setSpeedRuleFormOpen(false)}
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          className="primary-button"
                          disabled={speedRuleSaving}
                        >
                          {speedRuleSaving ? "A guardar…" : "Guardar regra"}
                        </button>
                      </div>
                    </form>
                  )}
                  {!hasAccess("vehicles.view") ? (
                    <p>Não tem permissão para consultar veículos.</p>
                  ) : dataWarning && devices.length === 0 ? (
                    <p role="alert">{dataWarning}</p>
                  ) : lastDataUpdatedAt === null && devices.length === 0 ? (
                    <p>A carregar veículos…</p>
                  ) : devices.some((device) => !device.deletedAt) ? (
                    <div className="alert-list">
                      {devices.filter((device) =>
                        !device.deletedAt,
                      ).map((device) => (
                        <article className="alert-card" key={device.id}>
                          <div className="alert-main">
                            <strong>{device.plate || device.name}</strong>
                            <span>{device.speedLimitKmh == null ? "Sem limite configurado" : `${device.speedLimitKmh} km/h`}</span>
                          </div>
                          <span className="alert-status acknowledged">{device.speedLimitKmh == null ? "Sem limite" : "Configurado"}</span>
                          {canManageVehicleSpeedRules() && (
                          <div className="alert-actions">
                            <button
                              type="button"
                              onClick={() => openSpeedRuleForm(device)}
                            >
                              Editar
                            </button>
                          </div>
                          )}
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="section-placeholder compact">
                      <p>
                        Não há veículos disponíveis.
                      </p>
                    </div>
                  )}
                </section>
              )}
              <div className="alert-filters" aria-label="Filtros de alertas">
                {alertGroupFilterId !== "all" && (
                  <div className="alert-filter-scope">
                    <span>
                      Grupo: {vehicleGroups.find(
                        (group) => group.id === alertGroupFilterId,
                      )?.name || "selecionado"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAlertGroupFilterId("all");
                        replaceDashboardLocation({
                          section: "alerts",
                          ...(alertStatusFilter !== "all"
                            ? { status: alertStatusFilter }
                            : {}),
                          ...(alertCategoryFilter !== "all"
                            ? { category: alertCategoryFilter }
                            : {}),
                        });
                      }}
                    >
                      Limpar grupo
                    </button>
                  </div>
                )}
                <label>
                  Estado
                  <select
                    value={alertStatusFilter}
                    onChange={(event) => {
                      const status = event.target.value;
                      if (!isAlertStatusFilter(status)) return;
                      setAlertStatusFilter(status);
                      replaceDashboardLocation({
                        section: "alerts",
                        ...(status !== "all" ? { status } : {}),
                        ...(alertCategoryFilter !== "all"
                          ? { category: alertCategoryFilter }
                          : {}),
                        ...(alertGroupFilterId !== "all"
                          ? { groupId: alertGroupFilterId }
                          : {}),
                      });
                    }}
                  >
                    <option value="all">Todos os estados</option>
                    <option value="open">Abertos</option>
                    <option value="acknowledged">Reconhecidos</option>
                    <option value="resolved">Resolvidos</option>
                  </select>
                </label>
                <label>
                  Categoria
                  <select
                    value={alertCategoryFilter}
                    onChange={(event) => {
                      const category = event.target.value;
                      if (
                        category !== "all" &&
                        !isOverviewAlertCategory(category)
                      ) {
                        return;
                      }
                      setAlertCategoryFilter(category);
                      replaceDashboardLocation({
                        section: "alerts",
                        ...(alertStatusFilter !== "all"
                          ? { status: alertStatusFilter }
                          : {}),
                        ...(category !== "all" ? { category } : {}),
                        ...(alertGroupFilterId !== "all"
                          ? { groupId: alertGroupFilterId }
                          : {}),
                      });
                    }}
                  >
                    <option value="all">Todas as categorias</option>
                    <option value="overspeed">Excesso de velocidade</option>
                    <option value="ignition">Ignição</option>
                    <option value="batteryOrOffline">Bateria / desconexão</option>
                    <option value="geofence">Geocerca</option>
                  </select>
                </label>
              </div>
              {alertsLoading ? (
                <div className="section-placeholder"><p>Carregando alertas…</p></div>
              ) : alertsLoadError ? (
                <EmptyState
                  icon={<CircleGauge size={28} />}
                  title="Não foi possível carregar alertas"
                  description={alertsLoadError}
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setAlertsRefreshVersion((version) => version + 1)}
                    >
                      Tentar novamente
                    </button>
                  )}
                />
              ) : alerts.length === 0 ? (
                <EmptyState
                  icon={<CircleGauge size={28} />}
                  title="Sem alertas"
                  description="Não existem eventos registados para os veículos permitidos."
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setAlertsRefreshVersion((version) => version + 1)}
                    >
                      Actualizar alertas
                    </button>
                  )}
                />
              ) : filteredAlerts.length === 0 ? (
                <EmptyState
                  icon={<CircleGauge size={28} />}
                  title="Sem alertas correspondentes"
                  description="Não existem alertas para os filtros seleccionados."
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setAlertStatusFilter("all");
                        setAlertCategoryFilter("all");
                        replaceDashboardLocation({
                          section: "alerts",
                          ...(alertGroupFilterId !== "all"
                            ? { groupId: alertGroupFilterId }
                            : {}),
                        });
                      }}
                    >
                      Limpar filtros
                    </button>
                  )}
                />
              ) : (
                <div className="alert-list alert-event-list">
                  {filteredAlerts.map((alert) => {
                    const device = devices.find((item) => item.id === alert.device_id);
                    const category = getOverviewAlertCategory(alert);
                    const AlertIcon = category === "overspeed" ? CircleGauge
                      : category === "geofence" ? Pentagon
                        : category === "batteryOrOffline" ? BatteryWarning
                          : category === "ignition" ? Power : Bell;
                    return (
                      <article className="alert-card" key={alert.event_id}>
                        <span className="alert-event-icon"><AlertIcon size={18} aria-hidden="true" /></span>
                        <div className="alert-main">
                          <strong>{alertTypeLabels.get(alert.type) || alert.type}</strong>
                          <span>
                            {device?.name ||
                              (accessRoleCode === "developer"
                                ? `Veículo ${alert.device_id}`
                                : "Veículo")}
                          </span>
                          <small>{new Date(alert.event_time).toLocaleString("pt-MZ")}</small>
                        </div>
                        <span className={`alert-status ${alert.status}`}>
                          {alert.status === "open"
                            ? "Aberto"
                            : alert.status === "acknowledged"
                              ? "Reconhecido"
                              : "Resolvido"}
                        </span>
                        {["developer", "owner", "manager"].includes(accessRoleCode) && hasAccess("alerts.acknowledge") && (
                          <div className="alert-actions">
                            {alert.status === "open" && (
                              <button onClick={() => void updateAlertStatus(alert.event_id, "acknowledged")}>
                                Reconhecer
                              </button>
                            )}
                            {alert.status !== "resolved" && (
                              <button onClick={() => void updateAlertStatus(alert.event_id, "resolved")}>
                                Resolver
                              </button>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : activeSection === "users" ? (
            <div className="users-layout">
              {accessRoleCode === "developer" &&
                (planOptionsLoading || planOptionsError) && (
                  <div
                    className={`management-api-status ${planOptionsError ? "error" : ""}`}
                    role={planOptionsError ? "alert" : "status"}
                    aria-live={planOptionsError ? "assertive" : "polite"}
                  >
                    {planOptionsLoading ? "A carregar planos…" : (
                      <>
                        <span>{planOptionsError}</span>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => setPlanOptionsRefreshVersion((version) => version + 1)}
                        >
                          Tentar novamente
                        </button>
                      </>
                    )}
                  </div>
                )}
              {hasAccess("users.manage") && (
                <div className="section-tabs users-subtabs" role="tablist" aria-label="Gestão de utilizadores">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={usersActiveTab === "users"}
                    className={usersActiveTab === "users" ? "active" : ""}
                    onClick={() => setUsersActiveTab("users")}
                  >
                    Utilizadores
                  </button>
                  {(accessRoleCode === "developer" || accessRoleCode === "owner") && <button
                    type="button"
                    role="tab"
                    aria-selected={usersActiveTab === "organizations"}
                    className={usersActiveTab === "organizations" ? "active" : ""}
                    onClick={() => setUsersActiveTab("organizations")}
                  >
                    Organizações
                  </button>}
                </div>
              )}
              {hasAccess("users.manage") && (
                <div className="users-toolbar">
                  <div>
                    <strong>
                      {usersActiveTab === "organizations" ? "Organizações" : "Gestão de acessos"}
                    </strong>
                    <span>
                      {usersActiveTab === "organizations"
                        ? "Consulte as organizações e os planos atribuídos."
                        : "Crie contas e limite os veículos visíveis por utilizador."}
                    </span>
                  </div>
                </div>
              )}
              {hasAccess("users.manage") && usersActiveTab === "organizations" && (
                <div className="organization-group-layout">
                  <div className="organizations-list">
                    <strong>Organizações</strong>
                    <div className="section-tabs user-status-tabs" role="tablist" aria-label="Estado das organizações">
                      {([["active", "Ativas"], ["suspended", "Suspensas"]] as const).map(([status, label]) => (
                        <button key={status} type="button" role="tab" aria-selected={organizationStatusTab === status}
                          className={organizationStatusTab === status ? "active" : ""}
                          onClick={() => setOrganizationStatusTab(status)}>
                          {label} ({organizations.filter((organization) => organization.status === status).length})
                        </button>
                      ))}
                    </div>
                    {organizationsLoadError ? (
                      <EmptyState
                        compact
                        icon={<Users size={24} />}
                        title="Não foi possível carregar organizações"
                        description={organizationsLoadError}
                        action={(
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => setOrganizationRefreshVersion((version) => version + 1)}
                          >
                            Tentar novamente
                          </button>
                        )}
                      />
                    ) : organizations.filter((organization) => organization.status === organizationStatusTab).length === 0 ? (
                      <EmptyState
                        compact
                        icon={<Users size={24} />}
                        title={organizationStatusTab === "active" ? "Sem organizações ativas" : "Sem organizações suspensas"}
                        description={organizationStatusTab === "active"
                          ? "Não existem organizações ativas para apresentar."
                          : "Não existem organizações suspensas para apresentar."}
                        action={organizationStatusTab === "active" && accessRoleCode === "developer" && hasAccess("users.manage") ? (
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => setOrganizationCreateOpen(true)}
                          >
                            Nova organização
                          </button>
                        ) : undefined}
                      />
                    ) : searchedOrganizations.length === 0 ? (
                      <SearchEmptyMessage term={search.trim()} />
                    ) : searchedOrganizations.map((organization) => (
                      <article key={organization.id}>
                        <strong>{organization.name}</strong>
                        <span>
                          {organization.kind === "owner"
                            ? "Dono"
                            : organization.kind === "platform"
                              ? "Plataforma"
                              : organization.kind === "individual"
                                ? "Cliente individual"
                                : "Cliente empresa"}
                          {" · "}
                          {organization.status === "active" ? "Activa" : "Suspensa"}
                          {" · Plano "}
                          {organization.planCode || "não atribuído"}
                        </span>
                        {accessRoleCode === "developer" && (
                          <>
                          <label>
                            Plano
                            <select
                              value={organization.planId || ""}
                              disabled={planOptionsLoading || Boolean(planOptionsError)}
                              onChange={(event) =>
                                void changeOrganizationPlan(organization, event.target.value)
                              }
                            >
                              <option value="" disabled>
                                {planOptionsLoading
                                  ? "A carregar planos…"
                                  : planOptionsError
                                    ? "Planos indisponíveis"
                                    : "Escolha um plano"}
                              </option>
                              {activePlanOptions.map((plan) => (
                                <option key={plan.id} value={plan.id}>{plan.name}</option>
                              ))}
                            </select>
                          </label>
                          <div className="organization-actions">
                            <button type="button" className="secondary-button"
                              disabled={organizationStatusSavingId !== null}
                              onClick={() => void changeOrganizationStatus(organization)}>
                              {organization.status === "active" ? "Suspender" : "Restaurar"}
                            </button>
                          </div>
                          </>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              )}
              {usersActiveTab === "users" && (
                <div className="section-tabs user-status-tabs" role="tablist" aria-label="Estado dos utilizadores">
                  {([
                    ["active", "Ativos"],
                    ["disabled", "Desativados"],
                    ["deleted", "Removidos"],
                  ] as const).map(([status, label]) => (
                    <button key={status} type="button" role="tab" aria-selected={userStatusTab === status}
                      className={userStatusTab === status ? "active" : ""}
                      onClick={() => setUserStatusTab(status)}>
                      {label} ({fleetUsers.filter((user) => userLifecycleStatus(user) === status).length})
                    </button>
                  ))}
                </div>
              )}
              {usersActiveTab === "users" && (usersLoading ? (
                <div className="section-placeholder"><p>Carregando utilizadores…</p></div>
              ) : usersLoadError ? (
                <EmptyState icon={<Users size={28} />} title="Não foi possível carregar utilizadores"
                  description={usersLoadError}
                  action={<button type="button" className="secondary-button" onClick={() => setUsersRefreshVersion((version) => version + 1)}>Tentar novamente</button>} />
              ) : fleetUsers.filter((user) => userLifecycleStatus(user) === userStatusTab).length === 0 ? (
                <EmptyState
                  icon={<Users size={28} />}
                  title="Sem utilizadores"
                  description="Não existem contas neste estado."
                  action={hasAccess("users.manage") && (accessRoleCode === "developer" || accessRoleCode === "owner") ? (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={openUserCreateDrawer}
                    >
                      Novo utilizador
                    </button>
                  ) : undefined}
                />
              ) : searchedFleetUsers.length === 0 ? (
                <SearchEmptyMessage term={search.trim()} />
              ) : (
                <div className="user-list">
                  {searchedFleetUsers.map((user) => (
                    <article className="user-card" key={user.id}>
                      <div className="user-avatar">
                        {(user.displayName || user.email || "U").charAt(0).toUpperCase()}
                      </div>
                      <div className="user-main">
                        <strong>{user.displayName || user.email || "Utilizador"}</strong>
                        <span>{user.email || "Email indisponível"}</span>
                        {userStatusTab === "disabled" && (
                          <span>{user.blockedUntil ? `Até ${formatReportDateTime(user.blockedUntil)}` : "Tempo indeterminado"}</span>
                        )}
                        {userStatusTab === "deleted" && (
                          <span>Eliminado: {user.deletedAt ? formatReportDateTime(user.deletedAt) : "—"} · Motivo: {user.deletionReason || "—"}</span>
                        )}
                        {user.deletionRequestPending && <span className="user-pending-request">Pedido de eliminação pendente</span>}
                      </div>
                      <span className="user-role">{getRoleLabel(user.role)}</span>
                      <span className="user-device-count">
                        {user.role === "developer" || user.role === "owner"
                          ? "Frota completa"
                          : `${user.deviceIds.length} veículo${user.deviceIds.length === 1 ? "" : "s"}`}
                      </span>
                      <span className={userStatusTab === "active" ? "user-state" : "user-state disabled"}>
                        {userStatusTab === "active" ? "Ativo" : userStatusTab === "disabled" ? "Desativado" : "Removido"}
                      </span>
                      {hasAccess("users.manage") && (
                        <div className="user-card-actions">
                          {(accessRoleCode === "developer" || accessRoleCode === "owner") &&
                            effectivePermissions.includes("users.manage") && !accessBlockedReason && (
                            <button
                              type="button"
                              className="edit-user-button"
                              onClick={(event) => {
                                overviewUserTriggerRef.current = event.currentTarget;
                                setOverviewUserId(user.id);
                              }}
                            >
                              Ver ficha
                            </button>
                          )}
                          {(accessRoleCode === "developer" || accessRoleCode === "owner") && userStatusTab !== "deleted" && <button
                            type="button"
                            className="edit-user-button"
                            onClick={() => {
                              setUserEditError("");
                              setUserPermissionsError("");
                              setUserEditTab("user");
                              setEditingUser(user);
                            }}
                          >
                            Editar
                          </button>}
                          {canManageUserLifecycle(user) && userStatusTab === "active" && (
                            <button type="button" className="edit-user-button" disabled={lifecycleSaving} onClick={() => {
                              setLifecycleError("");
                              setLifecycleDuration("indefinite");
                              setLifecycleAction({ action: "block", user });
                            }}>Desativar</button>
                          )}
                          {canManageUserLifecycle(user) && userStatusTab === "disabled" && (
                            <button type="button" className="edit-user-button" disabled={lifecycleSaving}
                              onClick={() => void changeUserLifecycle(user, "unblock", {})}>Reativar</button>
                          )}
                          {canManageUserLifecycle(user) && userStatusTab !== "deleted" && (
                            <button type="button" className="edit-user-button"
                              disabled={lifecycleSaving || (accessRoleCode !== "developer" && user.deletionRequestPending === true)}
                              onClick={() => {
                                setLifecycleError("");
                                setLifecycleAction({ action: "delete", user });
                              }}>
                              {accessRoleCode === "developer" ? "Eliminar" : "Solicitar eliminação"}
                            </button>
                          )}
                          {canManageUserLifecycle(user) && userStatusTab === "deleted" && accessRoleCode === "developer" && (
                            <button type="button" className="edit-user-button" disabled={lifecycleSaving}
                              onClick={() => {
                                setLifecycleError("");
                                setLifecycleAction({ action: "restore", user });
                              }}>Restaurar</button>
                          )}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ))}
            </div>
          ) : activeSection === "geofences" ? (
            <div className="geofence-layout">
              {hasAccess("geofences.create") && (
                <form className="geofence-form" onSubmit={saveGeofence}
                  onInvalid={(event) => {
                    const message = formValidationMessage(event);
                    if (message) setGeofenceFormError(message);
                  }}
                  aria-describedby="geofence-form-error"
                >
                  <p className="required-legend">* Campos obrigatórios</p>
                  <label>
                    Nome *
                    <input name="name" required minLength={2} placeholder="Ex.: Depósito central" />
                  </label>
                  <div className="geofence-mode-switch" role="group" aria-label="Tipo de área">
                    <button
                      type="button"
                      className={geofenceDraftMode === "circle" ? "active" : ""}
                      onClick={() => {
                        setGeofenceDraftMode("circle");
                        setGeofenceDraftCenter(null);
                        setGeofenceDraftPoints([]);
                      }}
                    >
                      Círculo
                    </button>
                    <button
                      type="button"
                      className={geofenceDraftMode === "polygon" ? "active" : ""}
                      onClick={() => {
                        setGeofenceDraftMode("polygon");
                        setGeofenceDraftCenter(null);
                        setGeofenceDraftPoints([]);
                      }}
                    >
                      Polígono
                    </button>
                  </div>
                  <label className="geofence-area-field">
                    <span>
                      Área *
                      <InfoTip label="Como definir a área">
                        No modo círculo, clique no mapa para marcar o centro e defina o raio. No modo polígono, clique em pelo menos três pontos para desenhar o perímetro; use Desfazer para remover o último ponto.
                      </InfoTip>
                    </span>
                    <input
                      value={geofenceDraftSummary}
                      readOnly
                    />
                    <input type="hidden" name="area" value={geofenceDraftArea} />
                  </label>
                  <div className="geofence-vehicle-field">
                    <span>
                      Veículos *
                      <InfoTip label="Atribuição de veículos">
                        A geocerca só gera eventos para os veículos seleccionados.
                      </InfoTip>
                    </span>
                    <div
                      ref={geofenceVehiclePickerRef}
                      className={`geofence-vehicle-picker${geofenceVehiclePickerOpen ? " open" : ""}`}
                    >
                      <button
                        ref={geofenceVehiclePickerTriggerRef}
                        type="button"
                        className="geofence-vehicle-picker-trigger"
                        aria-label="Seleccionar veículos para a geocerca"
                        aria-expanded={geofenceVehiclePickerOpen}
                        aria-controls="geofence-vehicle-picker-options"
                        onClick={() => {
                          if (geofenceVehiclePickerOpen) {
                            setGeofenceDraftDeviceIds(geofenceSelectedDeviceIds);
                            setGeofenceVehiclePickerOpen(false);
                          } else {
                            setGeofenceDraftDeviceIds(geofenceSelectedDeviceIds);
                            setGeofenceVehiclePickerOpen(true);
                          }
                        }}
                      >
                        <span>{geofenceSelectedSummary}</span>
                        <ChevronDown size={16} aria-hidden="true" />
                      </button>
                      {geofenceVehiclePickerOpen && (
                        <div
                          id="geofence-vehicle-picker-options"
                          className="geofence-vehicle-picker-menu"
                          role="group"
                          aria-label="Veículos disponíveis"
                        >
                          {devices.length === 0 ? (
                            <p className="geofence-vehicle-picker-empty">
                              Sem veículos disponíveis.
                            </p>
                          ) : devices.map((device) => (
                            <label className="geofence-vehicle-option" key={device.id}>
                              <span>{device.plate || device.name}</span>
                              <input
                                type="checkbox"
                                checked={geofenceDraftDeviceIds.includes(device.id)}
                                aria-label={`Seleccionar ${device.plate || device.name}`}
                                onChange={() => setGeofenceDraftDeviceIds((current) =>
                                  current.includes(device.id)
                                    ? current.filter((id) => id !== device.id)
                                    : [...current, device.id],
                                )}
                              />
                            </label>
                          ))}
                          <div className="geofence-vehicle-picker-actions">
                            <button
                              type="button"
                              onClick={() => {
                                setGeofenceSelectedDeviceIds(geofenceDraftDeviceIds);
                                setGeofenceVehiclePickerOpen(false);
                              }}
                            >
                              Aplicar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    {geofenceSelectedDeviceIds.map((deviceId) => (
                      <input
                        type="hidden"
                        name="deviceIds"
                        value={deviceId}
                        key={deviceId}
                      />
                    ))}
                  </div>
                  {geofenceDraftMode === "circle" ? (
                    <label>
                      Raio (metros)
                      <input
                        type="number"
                        min={50}
                        max={50000}
                        value={geofenceDraftRadius}
                        onChange={(event) => setGeofenceDraftRadius(
                          Math.min(50000, Math.max(50, Number(event.target.value) || 50)),
                        )}
                      />
                    </label>
                  ) : (
                    <div className="geofence-draw-actions">
                      <span>
                        {geofenceDraftPoints.length < 3
                          ? `Adicione ${3 - geofenceDraftPoints.length} ponto(s) para fechar a área`
                          : `${geofenceDraftPoints.length} pontos adicionados`}
                      </span>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!geofenceDraftPoints.length}
                        onClick={() => setGeofenceDraftPoints((current) => current.slice(0, -1))}
                      >
                        <Undo2 size={15} /> Desfazer
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!geofenceDraftPoints.length}
                        onClick={() => setGeofenceDraftPoints([])}
                      >
                        <X size={15} /> Limpar
                      </button>
                    </div>
                  )}
                  <label className="geofence-description">
                    Descrição
                    <input name="description" placeholder="Descrição opcional" />
                  </label>
                  <p id="geofence-form-error" className="form-error" role="alert">{geofenceFormError}</p>
                  <button type="submit" className="primary-button">
                    Criar geocerca
                  </button>
                </form>
              )}
              <div className="geofence-map-wrap">
                <TrackerMap
                  latitude={geofenceDraftMode === "circle" && geofenceDraftCenter
                    ? geofenceDraftCenter[0]
                    : geofenceMapCenter?.[0] ?? latitude}
                  longitude={geofenceDraftMode === "circle" && geofenceDraftCenter
                    ? geofenceDraftCenter[1]
                    : geofenceMapCenter?.[1] ?? longitude}
                  name="Mapa de geocercas"
                  state="static"
                  showVehicleMarker={false}
                  route={geofenceDraftMode === "polygon" ? geofenceDraftPoints : []}
                  draftPoints={geofenceDraftMode === "polygon" ? geofenceDraftPoints : []}
                  geofenceAreas={[
                    ...geofences.map((geofence) => geofence.area),
                    ...(geofenceDraftArea ? [geofenceDraftArea] : []),
                  ]}
                  onMapClick={hasAccess("geofences.create")
                    ? (clickedLatitude, clickedLongitude) => {
                        if (geofenceDraftMode === "circle") {
                          setGeofenceDraftCenter([clickedLatitude, clickedLongitude]);
                          setGeofenceMapCenter([clickedLatitude, clickedLongitude]);
                        } else {
                          setGeofenceDraftPoints((current) => [
                            ...current,
                            [clickedLatitude, clickedLongitude],
                          ]);
                        }
                      }
                    : undefined}
                />
              </div>
              <div className="geofence-list">
                {geofencesLoading ? (
                  <p className="trip-empty">Carregando geocercas…</p>
                ) : geofenceLoadError ? (
                  <EmptyState
                    icon={<MapPinned size={28} />}
                    title="Não foi possível carregar geocercas"
                    description={geofenceLoadError}
                    action={(
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setGeofenceRefreshVersion((version) => version + 1)}
                      >
                        Tentar novamente
                      </button>
                    )}
                  />
                ) : geofences.length === 0 ? (
                  <EmptyState
                    icon={<MapPinned size={28} />}
                    title="Sem geocercas"
                    description="Nenhuma área foi criada no Traccar."
                    action={hasAccess("geofences.create") ? (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                          document.querySelector<HTMLInputElement>(
                            '.geofence-form input[name="name"]',
                          )?.focus();
                        }}
                      >
                        Criar primeira geocerca
                      </button>
                    ) : undefined}
                  />
                ) : geofences.map((geofence) => (
                  <article className="geofence-card" key={geofence.id}>
                    <div>
                      <strong>{geofence.name}</strong>
                      <span>{geofence.description || "Sem descrição"}</span>
                      <small>{geofence.area}</small>
                    </div>
                    {hasAccess("geofences.delete") && (
                      <button type="button" onClick={() => void deleteGeofence(geofence.id)}>
                        Eliminar
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </div>
          ) : activeSection === "audit" ? (
            <div className="audit-layout">
              <div className="audit-toolbar">
                <label className="audit-search-box">
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    value={auditSearch}
                    onChange={(event) => setAuditSearch(event.target.value)}
                    placeholder="Pesquisar nesta página"
                    aria-label="Pesquisar registos de auditoria"
                  />
                </label>
                <select
                  value={auditEntityFilter}
                  onChange={(event) => {
                    setAuditEntityFilter(event.target.value as typeof auditEntityFilter);
                    setAuditPage(1);
                  }}
                  aria-label="Filtrar auditoria por entidade"
                >
                  <option value="all">Todas as entidades</option>
                  <option value="alert">Alertas</option>
                  <option value="geofence">Geocercas</option>
                  <option value="group">Grupos de veículos</option>
                  <option value="organization">Organizações</option>
                  <option value="plan">Planos</option>
                  <option value="user">Utilizadores</option>
                  <option value="vehicle">Veículos</option>
                </select>
                <label className="audit-date-filter">
                  <span>De</span>
                  <input
                    type="date"
                    value={auditFrom}
                    max={auditTo || undefined}
                    onChange={(event) => {
                      setAuditFrom(event.target.value);
                      setAuditPage(1);
                    }}
                    aria-label="Data inicial da auditoria"
                  />
                </label>
                <label className="audit-date-filter">
                  <span>Até</span>
                  <input
                    type="date"
                    value={auditTo}
                    min={auditFrom || undefined}
                    onChange={(event) => {
                      setAuditTo(event.target.value);
                      setAuditPage(1);
                    }}
                    aria-label="Data final da auditoria"
                  />
                </label>
                <button
                  type="button"
                  className="audit-refresh-button"
                  onClick={() => setAuditRefreshVersion((version) => version + 1)}
                  disabled={auditLoading}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  Atualizar
                </button>
              </div>
              {auditLoading ? (
                <div className="section-placeholder"><p>Carregando auditoria…</p></div>
              ) : auditLoadError ? (
                <EmptyState
                  icon={<ShieldCheck size={28} />}
                  title="Não foi possível carregar a auditoria"
                  description={auditLoadError}
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setAuditRefreshVersion((version) => version + 1)}
                    >
                      Tentar novamente
                    </button>
                  )}
                />
              ) : auditEntries.length === 0 ? (
                <EmptyState
                  icon={<ShieldCheck size={28} />}
                  title="Sem ações registadas"
                  description="Altere o período ou aguarde por novas acções administrativas."
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setAuditFrom("");
                        setAuditTo("");
                        setAuditEntityFilter("all");
                        setAuditSearch("");
                        setAuditPage(1);
                      }}
                    >
                      Limpar filtros
                    </button>
                  )}
                />
              ) : filteredAuditEntries.length === 0 ? (
                <EmptyState
                  icon={<Search size={28} />}
                  title="Sem resultados"
                  description="Altere os filtros ou o texto de pesquisa."
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setAuditEntityFilter("all");
                        setAuditSearch("");
                        setAuditPage(1);
                      }}
                    >
                      Limpar pesquisa e entidade
                    </button>
                  )}
                />
              ) : (
                <div className="audit-list">
                  {filteredAuditEntries.map((entry) => {
                    const vehicle = entry.entity_type === "vehicle"
                      ? devices.find((device) => String(device.id) === entry.entity_id)
                      : undefined;
                    return (
                      <article className="audit-card" key={entry.id}>
                        <div className="audit-icon"><ShieldCheck size={17} /></div>
                        <div className="audit-main">
                          <strong>{getAuditActionLabel(entry.action)}</strong>
                          <span>
                            {entry.entity_type === "vehicle"
                              ? vehicle?.plate || vehicle?.name || "Veículo"
                              : getAuditEntityLabel(entry.entity_type)}
                          </span>
                          <small>
                            {entry.actor_display_name ||
                              (accessRoleCode === "developer" && entry.user_id
                                ? `ID ${entry.user_id.slice(0, 8)}`
                                : "Conta removida")}
                          </small>
                        </div>
                        <time>{new Date(entry.created_at).toLocaleString("pt-MZ")}</time>
                        {Object.keys(entry.details || {}).length > 0 && (
                          <div className="audit-entry-details">
                            <p>{getAuditDetailsSummary(entry.details || {})}</p>
                            {accessRoleCode === "developer" && (
                              <details>
                                <summary>Ver detalhes técnicos</summary>
                                <pre>{JSON.stringify(entry.details, null, 2)}</pre>
                              </details>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
              {auditTotalPages > 1 && (
                <div className="audit-pagination" aria-label="Paginação da auditoria">
                  <span>
                    Página {auditPage} de {auditTotalPages} · {auditTotal} registos
                  </span>
                  <div>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={auditPage <= 1 || auditLoading}
                      onClick={() => setAuditPage((page) => Math.max(1, page - 1))}
                    >
                      Anterior
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={auditPage >= auditTotalPages || auditLoading}
                      onClick={() => setAuditPage((page) => Math.min(auditTotalPages, page + 1))}
                    >
                      Seguinte
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : activeSection === "settings" && accessRoleCode === "developer" ? (
            <div className="platform-settings-layout">
              <section className="settings-profile" aria-labelledby="settings-profile-title">
                <h2 id="settings-profile-title">Meu perfil</h2>
                {settingsProfileLoading ? <p role="status">A carregar perfil…</p> : settingsProfile ? (
                  <>
                    <dl>
                      <div><dt>Nome</dt><dd>{settingsProfile.displayName?.trim() || "Não informado"}</dd></div>
                      <div><dt>Email</dt><dd>{settingsProfile.email?.trim() || "Não informado"}</dd></div>
                      <div><dt>Contacto</dt><dd>{settingsProfile.contact?.trim() || "Não informado"}</dd></div>
                      <div><dt>WhatsApp</dt><dd>{settingsProfile.whatsapp?.trim() || "Não informado"}</dd></div>
                      <div><dt>Papel</dt><dd>{settingsProfile.role ? getRoleLabel(settingsProfile.role) : "Não informado"}</dd></div>
                      <div><dt>Organização</dt><dd>{settingsProfile.organizationName?.trim() || "Sem organização associada"}</dd></div>
                    </dl>
                    {settingsProfile.emailVerificationRequired && <p>Alteração de email a aguardar confirmação.</p>}
                  </>
                ) : settingsProfileError ? <p role="alert">{settingsProfileError}</p> : <p role="status">A carregar perfil…</p>}
              </section>
              <div className="platform-settings-toolbar">
                <p>
                  Consulta apenas o estado das configurações existentes. Segredos e URLs dos webhooks não são apresentados nem alterados.
                </p>
                <button
                  type="button"
                  className="overview-link"
                  onClick={() => setPlatformSettingsRefreshVersion((version) => version + 1)}
                  disabled={
                    platformApiStatus === "checking" ||
                    platformChannelsStatus === "checking"
                  }
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  Atualizar estado
                </button>
              </div>
              <div className="platform-settings-grid">
                <article className="platform-setting-card">
                  <span className="platform-setting-icon"><Activity size={18} aria-hidden="true" /></span>
                  <div className="platform-setting-copy">
                    <h2>API da plataforma</h2>
                    <p>{platformApiMessage || "Verificação do endpoint público /health."}</p>
                  </div>
                  <span
                    className={`platform-status-pill ${platformApiStatus}`}
                    role="status"
                    aria-live="polite"
                  >
                    {getPlatformStatusLabel(platformApiStatus)}
                  </span>
                </article>
                <article className="platform-setting-card">
                  <span className="platform-setting-icon"><ShieldCheck size={18} aria-hidden="true" /></span>
                  <div className="platform-setting-copy">
                    <h2>Sessão administrativa</h2>
                    <p>
                      {platformChannelsStatus === "available"
                        ? "O backend aceitou a sessão autenticada."
                        : platformChannelsMessage || "A sessão será verificada pela API protegida."}
                    </p>
                  </div>
                  <span
                    className={`platform-status-pill ${platformChannelsStatus}`}
                    role="status"
                    aria-live="polite"
                  >
                    {getPlatformStatusLabel(platformChannelsStatus)}
                  </span>
                </article>
                <article className="platform-setting-card">
                  <span className="platform-setting-icon"><Bell size={18} aria-hidden="true" /></span>
                  <div className="platform-setting-copy">
                    <h2>Notificações por email</h2>
                    <p>{platformChannelsMessage || "Apenas verifica se existe configuração no backend; não testa entregas."}</p>
                  </div>
                  <span className={`platform-status-pill ${
                    platformChannelsStatus === "available"
                      ? platformChannels?.email ? "configured" : "unconfigured"
                      : platformChannelsStatus
                  }`} role="status" aria-live="polite">
                    {platformChannelsStatus === "available"
                      ? platformChannels?.email ? "Configurado" : "Não configurado"
                      : getPlatformStatusLabel(platformChannelsStatus)}
                  </span>
                </article>
                <article className="platform-setting-card">
                  <span className="platform-setting-icon"><Bell size={18} aria-hidden="true" /></span>
                  <div className="platform-setting-copy">
                    <h2>Notificações por WhatsApp</h2>
                    <p>{platformChannelsMessage || "Apenas verifica se existe configuração no backend; não testa entregas."}</p>
                  </div>
                  <span className={`platform-status-pill ${
                    platformChannelsStatus === "available"
                      ? platformChannels?.whatsapp ? "configured" : "unconfigured"
                      : platformChannelsStatus
                  }`} role="status" aria-live="polite">
                    {platformChannelsStatus === "available"
                      ? platformChannels?.whatsapp ? "Configurado" : "Não configurado"
                      : getPlatformStatusLabel(platformChannelsStatus)}
                  </span>
                </article>
                <article className="platform-setting-card">
                  <span className="platform-setting-icon"><MapPinned size={18} aria-hidden="true" /></span>
                  <div className="platform-setting-copy">
                    <h2>Traccar</h2>
                    <p>Ligação ao serviço de rastreamento.</p>
                  </div>
                  <span
                    className={`platform-status-pill ${platformIntegrationHealth.traccar}`}
                    role="status"
                    aria-live="polite"
                  >
                    {getPlatformStatusLabel(platformIntegrationHealth.traccar)}
                  </span>
                </article>
                <article className="platform-setting-card">
                  <span className="platform-setting-icon"><Info size={18} aria-hidden="true" /></span>
                  <div className="platform-setting-copy">
                    <h2>Base de dados</h2>
                    <p>Ligação à base de dados da plataforma.</p>
                  </div>
                  <span
                    className={`platform-status-pill ${platformIntegrationHealth.database}`}
                    role="status"
                    aria-live="polite"
                  >
                    {getPlatformStatusLabel(platformIntegrationHealth.database)}
                  </span>
                </article>
              </div>
              <p className="platform-settings-note" role="note">
                “Configurado” indica apenas que o backend tem um endereço de webhook definido; não confirma entrega. Os valores das variáveis de ambiente permanecem server-only.
              </p>
            </div>
          ) : (
          <div className="dashboard-grid map-dashboard-grid">
            <section className="map-panel">
              <div className="panel-heading">
                <div>
                  <p>
                    {mapMarkerVehicles.length
                      ? "Posições GPS disponíveis"
                      : devices.length
                        ? "Sem posições GPS válidas"
                        : "Sem veículos disponíveis"}
                  </p>
                  <h2>Mapa da frota</h2>
                </div>
                <span
                  className={`status ${selectedDevice
                    ? getVehicleDisplayState(selectedPosition, selectedDevice)
                    : "unknown"}`}
                >
                  {getVehicleStateIcon(
                    selectedDevice
                      ? getVehicleDisplayState(selectedPosition, selectedDevice)
                      : "unknown",
                  )}
                  {selectedDevice
                    ? getVehicleDisplayStateLabel(
                        getVehicleDisplayState(selectedPosition, selectedDevice),
                      )
                    : "Sem veículos"}
                </span>
              </div>
              {mapMarkerVehicles.length > 0 ? (
                <TrackerMap
                  layerSelector
                  latitude={
                    hasValidCoordinates
                      ? latitude
                      : mapMarkerVehicles[0].latitude
                  }
                  longitude={
                    hasValidCoordinates
                      ? longitude
                      : mapMarkerVehicles[0].longitude
                  }
                  name={selectedDevice?.name || "Veículo"}
                  course={selectedPosition?.course}
                  state={
                    selectedPositionStatus === "moving"
                      ? "moving"
                      : selectedPositionStatus === "stationary"
                        ? "static"
                        : "offline"
                  }
                  followPosition={false}
                  vehicles={mapMarkerVehicles}
                  focusDeviceId={selectedDevice?.id}
                  focusRequest={mapFocusRequest}
                  onVehicleMarkerClick={selectVehicleFromMapMarker}
                />
              ) : (
                <div className="map-no-position" role="status">
                  <MapPinned size={25} aria-hidden="true" />
                  <strong>
                    {devices.length
                      ? "Ainda não há posições GPS válidas para mostrar"
                      : "Não há veículos disponíveis para mostrar"}
                  </strong>
                  <span>
                    Veículos sem posição GPS não são colocados numa localização fictícia.
                  </span>
                </div>
              )}
            </section>

            <aside className="fleet-panel">
              <div className="panel-heading compact-heading">
                <div>
                  <p>Frota acessível</p>
                  <h2>
                    {mapHasActiveFilter
                      ? `${mapFilteredDevices.length} de ${devices.length}`
                      : `Veículos: ${devices.length}`}
                  </h2>
                </div>
              </div>
              <div className="fleet-filters">
                <label className="map-vehicle-search">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={mapSearch}
                    onChange={(event) => setMapSearch(event.target.value)}
                    placeholder="Pesquisar matrícula ou nome"
                    aria-label="Pesquisar veículos no mapa"
                  />
                </label>
                <div className={`state-filter-control ${vehicleStateFilter !== "all" ? vehicleStateFilter : ""}`}>
                  {getVehicleStateIcon(vehicleStateFilter)}
                  <select
                  value={vehicleStateFilter}
                  onChange={(event) => {
                    const state = event.target.value;
                    if (state !== "all" && !isDashboardVehicleState(state)) {
                      return;
                    }
                    setVehicleStateFilter(state);
                    replaceDashboardLocation({
                      section: "map",
                      ...(state !== "all" ? { state } : {}),
                      ...(mapGroupFilter !== "all" &&
                        hasAccess("groups.view")
                        ? { groupId: mapGroupFilter }
                        : {}),
                    });
                  }}
                  aria-label="Filtrar veículos por estado"
                >
                  <option value="all">Todos os estados</option>
                  <option value="moving">Em movimento</option>
                  <option value="parked">Parado</option>
                  <option value="idle">Ocioso</option>
                  <option value="offline">Offline / sem dados actuais</option>
                  </select>
                </div>
                {hasAccess("groups.view") && vehicleGroups.length > 0 && (
                  <select
                    value={mapGroupFilter}
                    onChange={(event) => {
                      const groupId = event.target.value;
                      setMapGroupFilter(groupId);
                      replaceDashboardLocation({
                        section: "map",
                        ...(vehicleStateFilter !== "all"
                          ? { state: vehicleStateFilter }
                          : {}),
                        ...(groupId !== "all" ? { groupId } : {}),
                      });
                    }}
                    aria-label="Filtrar veículos por grupo"
                  >
                    <option value="all">Todos os grupos</option>
                    {vehicleGroups.map((group) => (
                      <option key={group.id} value={group.id}>{group.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="device-list" aria-label="Veículos no mapa">
                {mapFilteredDevices.length === 0 && (
                  <EmptyState
                    className="device-list-empty"
                    compact
                    icon={<Search size={22} />}
                    title="Sem veículos para mostrar"
                    description="Ajuste a pesquisa ou os filtros de estado e grupo."
                    action={(
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                          setSearch("");
                          setMapSearch("");
                          setMapGroupFilter("all");
                          setVehicleStateFilter("all");
                        }}
                      >
                        Limpar filtros
                      </button>
                    )}
                  />
                )}
                {mapGroupSections.map((section) => (
                  <section className="map-vehicle-group" key={section.id}>
                    {section.name && (
                      <h3>{section.name}</h3>
                    )}
                    {section.devices.map((device) => {
                    const position = positionsByDevice.get(device.id);
                    const state = getVehicleDisplayState(position, device);
                    const positionTime = position?.fixTime || position?.deviceTime || undefined;
                    const deviceSpeedKmh = state !== "stale" &&
                        state !== "offline" && state !== "unknown" &&
                        position &&
                        Number.isFinite(position.speed) && position.speed >= 0
                      ? knotsToKilometersPerHour(position.speed)
                      : null;
                    return (
                      <article
                        className={`device-card ${selectedDevice?.id === device.id ? "selected" : ""} ${state}`}
                        key={device.id}
                      >
                        <button
                          type="button"
                          className="device-card-main"
                          aria-pressed={selectedDevice?.id === device.id}
                          ref={(element) => {
                            if (element) mapVehicleCardRefs.current.set(device.id, element);
                            else mapVehicleCardRefs.current.delete(device.id);
                          }}
                          onClick={() => focusMapVehicle(device)}
                        >
                          <span className="device-icon">
                            <VehicleTypeIcon type={getVehicleType(device)} size={17} />
                          </span>
                          <span className="device-card-copy">
                            <strong>{device.name}</strong>
                            {selectedDevice?.id === device.id && <span className="device-selected-label">Selecionado</span>}
                            <span className={!device.plate ? "no-plate" : ""}>
                              {device.plate || "Sem matrícula"}
                            </span>
                            <span className={`device-state-label ${state}`}>
                              {getVehicleStateIcon(state)}
                              {state === "stale"
                                ? "Sem estado actual"
                                : getVehicleDisplayStateLabel(state)}
                            </span>
                          </span>
                          <span className="device-speed">
                            <strong>
                              {deviceSpeedKmh === null
                                ? "— km/h"
                                : `${deviceSpeedKmh.toFixed(1)} km/h`}
                            </strong>
                            <small>
                              {positionTime
                                ? formatRelativeTime(positionTime)
                                : "Sem posição"}
                            </small>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="device-expand-button"
                          aria-label={
                            expandedMapDeviceId === device.id
                              ? `Recolher detalhes de ${device.name}`
                              : `Expandir detalhes de ${device.name}`
                          }
                          aria-expanded={expandedMapDeviceId === device.id}
                          onClick={() => setExpandedMapDeviceId((current) =>
                            current === device.id ? null : device.id,
                          )}
                        >
                          <ChevronDown
                            size={15}
                            className={expandedMapDeviceId === device.id ? "expanded" : ""}
                            aria-hidden="true"
                          />
                        </button>
                        {expandedMapDeviceId === device.id && (
                          <div className="device-card-expanded">
                            {renderVehicleQuickDetails(device)}
                          </div>
                        )}
                      </article>
                    );
                    })}
                  </section>
                ))}
              </div>
            </aside>
          </div>
          )}
        </section>
      </main>
      {viewingVehicle && (
        <Drawer
          open
          eyebrow="FICHA DO VEÍCULO"
          title={viewingVehicle.plate || viewingVehicle.name}
          titleId="vehicle-profile-title"
          closeLabel="Fechar ficha do veículo"
          className="vehicle-profile-modal"
          backdropClassName="vehicle-profile-print-backdrop"
          onClose={() => setViewingVehicle(null)}
        >
          <div className="vehicle-profile-modal-content">
            {selectedDevice && selectedDevice.id === viewingVehicle.id ? (
              <VehicleProfileView
                vehicle={{
                  ...viewingVehicle,
                  vehicleTypeLabel: vehicleTypeOptions.find((option) =>
                    option.value === (viewingVehicle.vehicleType || viewingVehicle.category),
                  )?.label || "—",
                }}
                sensitiveFields={[
                  ...(accessRoleCode === "developer" && hasAccess("sensitive.imei")
                    ? [{
                        label: "IMEI",
                        value: viewingVehicle.imei || viewingVehicle.uniqueId || "—",
                      }]
                    : []),
                  ...(hasAccess("sensitive.chassis")
                    ? [{ label: "Chassis", value: viewingVehicle.chassis || "—" }]
                    : []),
                  ...(hasAccess("sensitive.sim")
                    ? [{ label: "SIM / telefone", value: viewingVehicle.simPhone || "—" }]
                    : []),
                ]}
                tab={vehicleProfileTab}
                onTabChange={setVehicleProfileTab}
                position={{
                  speedKmh: profilePositionSpeed,
                  lastUpdate: profilePositionTime
                    ? formatRelativeTime(profilePositionTime)
                    : "—",
                  address: selectedPosition?.address,
                  coordinates: selectedPosition &&
                      isValidCoordinates(selectedPosition.latitude, selectedPosition.longitude)
                    ? `${selectedPosition.latitude.toFixed(5)}, ${selectedPosition.longitude.toFixed(5)}`
                    : "—",
                  warning: profilePositionWarning,
                }}
                stateLabel={getVehicleDisplayStateLabel(profileVehicleState)}
                state={profileVehicleState}
                stateIcon={getVehicleStateIcon(profileVehicleState)}
                trips={profileTrips}
                tripsLoading={tripsLoading}
                tripsError={tripsLoadError}
                onRefreshTrips={() => void loadTrips()}
                alerts={profileAlerts}
                alertsLoading={alertsLoading}
                alertsError={alertsLoadError}
                audit={profileAuditEntries}
                auditLoading={auditLoading}
                auditError={auditLoadError}
                showTrips={profileShowTrips}
                showAlerts={profileShowAlerts}
                showAudit={profileShowAudit}
              />
            ) : (
              <EmptyState
                compact
                icon={<WifiOff size={22} />}
                title="Dados do veículo indisponíveis"
                description="Actualize a frota e tente novamente."
                action={(
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setDataRefreshVersion((version) => version + 1)}
                  >
                    Tentar novamente
                  </button>
                )}
              />
            )}
            <div className="vehicle-profile-modal-actions">
              {hasAccess("map.view") && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setSelectedDeviceId(viewingVehicle.id);
                    setMapFocusRequest((request) => request + 1);
                    navigateToSection("map");
                  }}
                >
                  <MapPinned size={16} aria-hidden="true" />
                  Ver no mapa
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                onClick={() => window.print()}
                disabled={!hasAccess("vehicles.view")}
              >
                <Printer size={16} aria-hidden="true" />
                Exportar ficha
              </button>
              {hasAccess("vehicles.edit") && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setVehicleEditError("");
                    setEditingVehicle(viewingVehicle);
                    setViewingVehicle(null);
                  }}
                >
                  Editar
                </button>
              )}
              <button
                type="button"
                className="primary-button"
                onClick={() => setViewingVehicle(null)}
              >
                OK
              </button>
            </div>
          </div>
        </Drawer>
      )}
      {overviewUserId && activeSection === "users" &&
        (accessRoleCode === "developer" || accessRoleCode === "owner") &&
        effectivePermissions.includes("users.manage") && !accessBlockedReason && (
          <UserOverview
            key={overviewUserId}
            userId={overviewUserId}
            onClose={() => {
              setOverviewUserId(null);
              overviewUserTriggerRef.current?.focus();
            }}
            roleLabel={getRoleLabel}
            actionLabel={getAuditActionLabel}
            entityLabel={getAuditEntityLabel}
            formatDate={formatReportDateTime}
          />
        )}
      {vehicleFormOpen && (
        <Drawer
          open={vehicleFormOpen}
          eyebrow="CADASTRO DA FROTA"
          title="Novo veículo"
          closeLabel="Fechar formulário"
          onClose={() => setVehicleFormOpen(false)}
        >
            <form className="vehicle-form" onSubmit={saveVehicle} aria-describedby="vehicle-create-error"
              onInvalid={(event) => {
                const message = formValidationMessage(event);
                if (message) setVehicleFormError(message);
              }}
            >
              <p className="required-legend">* Campos obrigatórios</p>
              <label>Nome*<input name="name" required minLength={2} placeholder="Ex.: Veículo executivo" /></label>
              <label>Matrícula*<input name="plate" required maxLength={30} placeholder="Ex.: BAA-123-MC" /></label>
              <label>Marca<input name="brand" placeholder="Ex.: Toyota" /></label>
              <label>Modelo<input name="model" placeholder="Ex.: Hilux" /></label>
              <label>Ano<input name="year" type="number" min={1900} max={2100} placeholder="2026" /></label>
              <VehicleTypeSelect />
              <label>IMEI*<input name="imei" required minLength={8} placeholder="Número único do rastreador" /></label>
              <label>Cliente / proprietário<input name="ownerName" placeholder="Nome do cliente ou proprietário" /></label>
              <label>Cor<input name="color" placeholder="Ex.: Branco" /></label>
              <label>
                Organização responsável
                <select name="organizationId" defaultValue="">
                  <option value="">Não atribuída</option>
                  {organizations.map((organization) => (
                    <option key={organization.id} value={organization.id}>{organization.name}</option>
                  ))}
                </select>
              </label>
              <label>Chassis<input name="chassis" maxLength={100} /></label>
              <label>SIM / telefone<input name="simPhone" maxLength={50} /></label>
              <label className="vehicle-photo-field">Foto (URL opcional)<input name="photoUrl" type="url" placeholder="https://..." /></label>
              <p id="vehicle-create-error" className="form-error" role="alert">{vehicleFormError}</p>
              <div className="vehicle-form-actions">
                <button type="button" className="secondary-button" onClick={() => setVehicleFormOpen(false)}>Cancelar</button>
                <button type="submit" className="primary-button" disabled={vehicleFormSaving}>
                  {vehicleFormSaving ? "Cadastrando…" : "Cadastrar veículo"}
                </button>
              </div>
            </form>
        </Drawer>
      )}
      {editingVehicle && (
        <Drawer
          open={Boolean(editingVehicle)}
          eyebrow="GESTÃO DA FROTA"
          title="Editar veículo"
          closeLabel="Fechar edição"
          onClose={() => setEditingVehicle(null)}
        >
            <form className="vehicle-form" onSubmit={updateVehicle} aria-describedby="vehicle-edit-error"
              onInvalid={(event) => {
                const message = formValidationMessage(event);
                if (message) setVehicleEditError(message);
              }}
            >
              <p className="required-legend">* Campos obrigatórios</p>
              <label>Nome*<input name="name" required minLength={2} defaultValue={editingVehicle.name} /></label>
              <label>Matrícula*<input name="plate" required maxLength={30} defaultValue={editingVehicle.plate || ""} /></label>
              <label>Marca<input name="brand" defaultValue={editingVehicle.brand || ""} /></label>
              <label>Modelo<input name="model" defaultValue={editingVehicle.model || ""} /></label>
              <label>Ano<input name="year" type="number" min={1900} max={2100} defaultValue={editingVehicle.year || ""} /></label>
              <VehicleTypeSelect
                key={editingVehicle.id}
                defaultValue={getVehicleType(editingVehicle)}
              />
              {accessRoleCode === "developer" && (
                <label>
                  IMEI*
                  <input
                    name="imei"
                    required
                    minLength={8}
                    defaultValue={editingVehicle.imei || editingVehicle.uniqueId || ""}
                  />
                </label>
              )}
              <label>Cliente / proprietário<input name="ownerName" defaultValue={editingVehicle.ownerName || ""} /></label>
              <label>Cor<input name="color" defaultValue={editingVehicle.color || ""} /></label>
              <label className="vehicle-photo-field">Foto (URL opcional)<input name="photoUrl" type="url" defaultValue={editingVehicle.photoUrl || ""} /></label>
              <p id="vehicle-edit-error" className="form-error" role="alert">{vehicleEditError}</p>
              <div className="vehicle-form-actions">
                <button type="button" className="secondary-button" onClick={() => setEditingVehicle(null)}>
                  Cancelar
                </button>
                <button type="submit" className="primary-button">
                  Guardar alterações
                </button>
              </div>
            </form>
        </Drawer>
      )}
      {lifecycleAction && (
        <Drawer open eyebrow="GESTÃO DE ACESSOS"
          title={lifecycleAction.action === "block" ? "Desativar utilizador"
            : lifecycleAction.action === "restore" ? "Restaurar utilizador"
              : accessRoleCode === "developer" ? "Eliminar utilizador" : "Solicitar eliminação"}
          closeLabel="Fechar ação" closeDisabled={lifecycleSaving}
          className="user-lifecycle-modal" onClose={() => setLifecycleAction(null)}>
          <form className="vehicle-form" onSubmit={(event) => void submitUserLifecycle(event)}
            aria-describedby="user-lifecycle-error"
            onInvalid={(event) => {
              const message = formValidationMessage(event);
              if (message) setLifecycleError(message);
            }}>
            <p className="required-legend">* Campos obrigatórios</p>
            <p>Utilizador: {lifecycleAction.user.displayName || lifecycleAction.user.email || lifecycleAction.user.id}</p>
            {lifecycleAction.action === "block" ? (
              <>
                <fieldset className="lifecycle-duration">
                  <legend>Duração da desativação</legend>
                  <label><input type="radio" name="duration" checked={lifecycleDuration === "temporary"}
                    onChange={() => setLifecycleDuration("temporary")} /> Tempo determinado</label>
                  <label><input type="radio" name="duration" checked={lifecycleDuration === "indefinite"}
                    onChange={() => setLifecycleDuration("indefinite")} /> Tempo indeterminado</label>
                </fieldset>
                {lifecycleDuration === "temporary" && (
                  <label>Data e hora de expiração *
                    <input type="datetime-local" name="blockedUntil" required />
                  </label>
                )}
              </>
            ) : (
              <label>Motivo *
                <textarea name="reason" required minLength={3} maxLength={500} />
              </label>
            )}
            <p id="user-lifecycle-error" className="form-error" role="alert">{lifecycleError}</p>
            <div className="vehicle-form-actions">
              <button type="button" className="secondary-button" disabled={lifecycleSaving} onClick={() => setLifecycleAction(null)}>Cancelar</button>
              <button type="submit" className="primary-button" disabled={lifecycleSaving}>
                {lifecycleSaving ? "A guardar…" : lifecycleAction.action === "block" ? "Desativar"
                  : lifecycleAction.action === "restore" ? "Restaurar"
                    : accessRoleCode === "developer" ? "Eliminar" : "Solicitar eliminação"}
              </button>
            </div>
          </form>
        </Drawer>
      )}
      {editingUser && (
        <Drawer
          open={Boolean(editingUser)}
          eyebrow="GESTÃO DE ACESSOS"
          title="Editar utilizador"
          closeLabel="Fechar edição"
          className="user-edit-modal"
          onClose={() => setEditingUser(null)}
        >
          <div className="user-edit-tabs" role="tablist" aria-label="Secções do utilizador">
            <button
              type="button"
              id="user-edit-tab-user"
              role="tab"
              aria-selected={userEditTab === "user"}
              aria-controls="user-edit-panel-user"
              className={userEditTab === "user" ? "active" : ""}
              onClick={() => setUserEditTab("user")}
            >
              Utilizador
            </button>
            <button
              type="button"
              id="user-edit-tab-permissions"
              role="tab"
              aria-selected={userEditTab === "permissions"}
              aria-controls="user-edit-panel-permissions"
              className={userEditTab === "permissions" ? "active" : ""}
              onClick={() => setUserEditTab("permissions")}
            >
              Permissões
            </button>
          </div>
          <section
            id="user-edit-panel-user"
            className="user-edit-panel"
            role="tabpanel"
            aria-labelledby="user-edit-tab-user"
            hidden={userEditTab !== "user"}
          >
            <form className="vehicle-form" onSubmit={updateUser} aria-describedby="user-edit-error"
              onInvalid={(event) => {
                const message = formValidationMessage(event);
                if (message) setUserEditError(message);
              }}
            >
              <p className="required-legend">* Campos obrigatórios</p>
              <label>
                Nome *
                <input name="displayName" required minLength={2} defaultValue={editingUser.displayName || ""} />
              </label>
              <label>
                Papel *
                <select name="role" required defaultValue={editingUser.role}>
                  <option value="owner">Admin</option>
                  <option value="manager">Gestor</option>
                  <option value="dispatcher">Operador</option>
                  <option value="viewer">Visualizador</option>
                </select>
              </label>
              <fieldset className="user-password-actions">
                <legend>Segurança da conta</legend>
                <label>
                  Nova password
                  <input
                    name="adminPassword"
                    type="password"
                    minLength={12}
                    maxLength={128}
                    autoComplete="new-password"
                  />
                </label>
                <label>
                  Confirmar nova password
                  <input
                    name="adminPasswordConfirmation"
                    type="password"
                    minLength={12}
                    maxLength={128}
                    autoComplete="new-password"
                  />
                </label>
                <div className="vehicle-form-actions">
                  <button type="button" className="secondary-button" onClick={updateUserPassword}>
                    Alterar password
                  </button>
                  <button type="button" className="secondary-button" onClick={() => void sendUserRecoveryEmail()}>
                    Enviar recuperação por email
                  </button>
                  <button type="button" className="secondary-button" onClick={() => void revokeUserSessions()}>
                    Encerrar sessões
                  </button>
                </div>
              </fieldset>
              <fieldset className="user-device-picker">
                <legend>
                  Veículos atribuídos
                  <InfoTip label="Sobre veículos atribuídos">
                    Sem veículos selecionados, o utilizador não terá acesso a veículos. O papel Dono tem acesso à frota completa, independentemente desta seleção.
                  </InfoTip>
                </legend>
                {devices.length === 0 ? (
                  <p className="user-device-empty">Não há veículos disponíveis para atribuir.</p>
                ) : (
                  <div className="user-device-options">
                    {devices.map((device) => (
                      <label className="user-device-option" key={device.id}>
                        <input
                          type="checkbox"
                          name="deviceIds"
                          value={device.id}
                          defaultChecked={editingUser.deviceIds.includes(device.id)}
                        />
                        <span>
                          <strong>{device.name}</strong>
                          {device.plate && <small>{device.plate}</small>}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              <p id="user-edit-error" className="form-error" role="alert">{userEditError}</p>
              <div className="vehicle-form-actions">
                <button type="button" className="secondary-button" onClick={() => setEditingUser(null)}>
                  Cancelar
                </button>
                <button type="submit" className="primary-button">
                  Guardar alterações
                </button>
              </div>
            </form>
          </section>
          <section
            id="user-edit-panel-permissions"
            className="user-edit-panel"
            role="tabpanel"
            aria-labelledby="user-edit-tab-permissions"
            hidden={userEditTab !== "permissions"}
          >
            {editingUser.role === "developer" ? (
              <p className="section-note">
                O perfil Programador ignora os limites de planos e permissões individuais.
              </p>
            ) : (
              <form
                key={`${editingUser.id}-${editingUser.preset || "custom"}-${editingUser.permissions?.join("|") || ""}-${editingUser.sensitivePermissions?.join("|") || ""}-${editingUser.playbackMaxDays ?? 0}`}
                className="vehicle-form"
                onSubmit={updateUserPermissions}
              >
                <fieldset className="user-device-picker">
                  <legend>Permissões e plano do utilizador</legend>
                  <label>
                    Preset
                    <select name="preset" defaultValue={editingUser.preset || ""}>
                      <option value="">Personalizado</option>
                      {permissionPresetOptions.map((preset) => (
                        <option key={preset.value} value={preset.value}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="section-note">
                    Um preset substitui as permissões selecionadas ao guardar. Os limites do plano da organização continuam a prevalecer.
                    Ao guardar permissões individuais, estas substituem o preset herdado do papel. A API não identifica a origem atual das permissões deste utilizador.
                  </p>
                  <div className="user-device-options">
                    {userPermissionOptions.map(([permission, label]) => (
                      <label className="user-device-option" key={permission}>
                        <input
                          type="checkbox"
                          name="permissions"
                          value={permission}
                          defaultChecked={editingUser.permissions?.includes(permission) || false}
                        />
                        <span><strong>{label}</strong></span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="user-device-picker">
                  <legend>Dados sensíveis</legend>
                  <div className="user-device-options">
                    {sensitivePermissionOptions.map(([permission, label]) => (
                      <label className="user-device-option" key={permission}>
                        <input
                          type="checkbox"
                          name="sensitivePermissions"
                          value={permission}
                          defaultChecked={editingUser.sensitivePermissions?.includes(permission) || false}
                        />
                        <span><strong>{label}</strong></span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label>
                  Dias de reprodução histórica (0 = apenas hoje)
                  <input
                    name="playbackMaxDays"
                    type="number"
                    min={0}
                    max={365}
                    step={1}
                    defaultValue={editingUser.playbackMaxDays ?? 0}
                  />
                </label>
                {userPermissionsError && <p className="form-error">{userPermissionsError}</p>}
                <div className="vehicle-form-actions">
                  <button type="submit" className="primary-button">
                    Guardar permissões
                  </button>
                </div>
              </form>
            )}
          </section>
        </Drawer>
      )}
        {organizationCreateOpen && accessRoleCode === "developer" && (
        <Drawer
          open={organizationCreateOpen}
          eyebrow="GESTÃO DE ORGANIZAÇÕES"
          title="Nova organização"
          titleId="organization-create-title"
          closeLabel="Fechar criação de organização"
          className="organization-create-modal"
          closeDisabled={organizationCreateSaving}
          onClose={() => {
            setOrganizationCreateOpen(false);
            setOrganizationCreateError("");
          }}
        >
              <form className="vehicle-form organization-form" onSubmit={createOrganization}>
                <label>
                  Nome
                  <input name="organizationName" required minLength={2} maxLength={150} />
                </label>
                <label>
                  Tipo
                  <select name="organizationKind" defaultValue="customer">
                    <option value="platform">Plataforma</option>
                    <option value="owner">Dono/Revendedor</option>
                    <option value="customer">Cliente empresa</option>
                    <option value="individual">Cliente individual</option>
                  </select>
                </label>
                <label>
                  Contacto
                  <input name="organizationContact" maxLength={150} />
                </label>
                <label>
                  Email
                  <input name="organizationEmail" type="email" />
                </label>
                <label>
                  Telefone
                  <input name="organizationPhone" maxLength={50} />
                </label>
                <label>
                  NUIT
                  <input name="organizationNuit" maxLength={50} />
                </label>
                {accessRoleCode === "developer" ? (
                  <label>
                    Plano
                    <select
                      name="organizationPlan"
                      defaultValue=""
                      required
                      disabled={planOptionsLoading || Boolean(planOptionsError) || !activePlanOptions.length}
                    >
                      <option value="" disabled>
                        {planOptionsLoading
                          ? "A carregar planos…"
                          : planOptionsError
                            ? "Planos indisponíveis"
                            : activePlanOptions.length
                              ? "Escolha um plano"
                              : "Nenhum plano ativo"}
                      </option>
                      {activePlanOptions.map((plan) => (
                        <option key={plan.id} value={plan.id}>{plan.name}</option>
                      ))}
                    </select>
                    {planOptionsError && (
                      <button
                        type="button"
                        className="inline-retry-button"
                        onClick={() => setPlanOptionsRefreshVersion((version) => version + 1)}
                      >
                        Tentar novamente
                      </button>
                    )}
                  </label>
                ) : null}
                {organizationCreateError && (
                  <p className="form-error">{organizationCreateError}</p>
                )}
                <div className="vehicle-form-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setOrganizationCreateOpen(false)}
                    disabled={organizationCreateSaving}
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="primary-button"
                    disabled={organizationCreateSaving ||
                      (accessRoleCode === "developer" &&
                        (planOptionsLoading || Boolean(planOptionsError) || !activePlanOptions.length))}
                  >
                    {organizationCreateSaving ? "A criar…" : "Criar organização"}
                  </button>
                </div>
              </form>
          </Drawer>
        )}
      {userCreateOpen && (
        <Drawer
          open={userCreateOpen}
          eyebrow="GESTÃO DE ACESSOS"
          title="Novo utilizador"
          closeLabel="Fechar criação de utilizador"
          className="user-create-modal"
          closeDisabled={userCreateSaving}
          onClose={() => {
            setUserCreateOpen(false);
            setUserCreateError("");
            setUserCreateDeviceIds([]);
          }}
        >
            <form className="vehicle-form" onSubmit={createUser} aria-describedby="user-create-error"
              onInvalid={(event) => {
                const message = formValidationMessage(event);
                if (message) setUserCreateError(message);
              }}
            >
              <p className="required-legend">* Campos obrigatórios</p>
              <h3 className="user-create-section-title">Dados da conta</h3>
              <label>
                Nome *
                <input name="displayName" required minLength={2} maxLength={100} autoComplete="name" />
              </label>
              <label>
                Email *
                <input name="email" type="email" required autoComplete="email" />
              </label>
              <label>
                Papel *
                <span className="user-role-control">
                  <select name="role" required value={userCreateRole} onChange={(event) => {
                    setUserCreateRole(event.target.value);
                    setUserCreateDeviceIds([]);
                  }}>
                    <option value="owner">Admin</option>
                    <option value="manager">Gestor</option>
                    <option value="dispatcher">Operador</option>
                    <option value="viewer">Visualizador</option>
                  </select>
                  <InfoTip label="Sobre os papéis">
                    Admin pode gerir toda a frota. Gestor, operador e visualizador só veem os veículos atribuídos; as permissões são verificadas também no servidor.
                  </InfoTip>
                </span>
              </label>
              {accessRoleCode === "developer" && (
                <label>
                  Organização {userCreateRole !== "owner" && "*"}
                  <select name="organizationId" required={userCreateRole !== "owner"} value={userCreateOrganizationId}
                    onChange={(event) => { setUserCreateOrganizationId(event.target.value); setUserCreateDeviceIds([]); }}>
                    <option value="">{userCreateRole === "owner" ? "Criar organização automaticamente" : "Escolha uma organização"}</option>
                    {organizations.map((organization) => (
                      <option key={organization.id} value={organization.id}>
                        {organization.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {accessRoleCode === "developer" && userCreateRole === "owner" && !userCreateOrganizationId && (
                <label>Plano ativo *
                  <select name="planId" required defaultValue="" disabled={planOptionsLoading || Boolean(planOptionsError) || !activePlanOptions.length}>
                    <option value="" disabled>{planOptionsLoading ? "A carregar planos…" : planOptionsError ? "Planos indisponíveis" : "Escolha um plano ativo"}</option>
                    {activePlanOptions.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                  </select>
                  <span>A organização será criada automaticamente com o nome do Admin. Atribua veículos depois da criação.</span>
                  {planOptionsError && <button type="button" className="inline-retry-button" onClick={() => setPlanOptionsRefreshVersion((version) => version + 1)}>Tentar novamente</button>}
                </label>
              )}
              <label>
                Senha inicial *
                <input
                  name="password"
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
              <label>
                Confirmar senha *
                <input
                  name="passwordConfirmation"
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
              {!(accessRoleCode === "developer" && userCreateRole === "owner" && !userCreateOrganizationId) && (
              <fieldset className="user-device-picker">
                <legend>
                  Veículos atribuídos
                  <InfoTip label="Sobre veículos atribuídos">
                    Sem veículos selecionados, o utilizador não terá acesso a veículos. O papel Dono tem acesso à frota completa, independentemente desta seleção.
                  </InfoTip>
                </legend>
                {devices.length === 0 ? (
                  <p className="user-device-empty">Não há veículos disponíveis para atribuir.</p>
                ) : (
                  <div className="user-device-options">
                    {devices.map((device) => (
                      <label className="user-device-option" key={device.id}>
                        <input
                          type="checkbox"
                          name="deviceIds"
                          value={device.id}
                          checked={userCreateDeviceIds.includes(device.id)}
                          onChange={(event) => {
                            setUserCreateDeviceIds((current) =>
                              event.target.checked
                                ? [...current, device.id]
                                : current.filter((id) => id !== device.id),
                            );
                          }}
                        />
                        <span>
                          <strong>{device.name}</strong>
                          {device.plate && <small>{device.plate}</small>}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              )}
              {userCreateRole !== "owner" && (
                <fieldset className="user-device-picker" disabled={userCreateSaving || Boolean(userCreatePartial)}>
                  <legend>Permissões</legend>
                  {accessRoleCode === "developer" && !userCreateOrganizationId ? (
                    <p className="section-note">Escolha uma organização para carregar o preset do papel.</p>
                  ) : userCreatePresetLoading ? (
                    <p className="section-note">A carregar permissões do papel…</p>
                  ) : userCreatePresetError ? (
                    <>
                      <p className="form-error" role="alert">{userCreatePresetError} A conta será criada com o preset herdado, sem personalização.</p>
                      <button type="button" className="secondary-button" onClick={() => setUserCreatePresetRefresh((version) => version + 1)}>Tentar novamente</button>
                    </>
                  ) : userCreatePreset?.scope === `${accessRoleCode}:${userCreateOrganizationId}:${userCreateRole}` && (
                    <>
                      <p className="section-note">O preset é herdado se não alterar as permissões. Se personalizar, a conta é ativada primeiro com o preset e as alterações são aplicadas depois; uma falha pode deixar o acesso herdado ativo.</p>
                      <div className="user-device-options">
                        {[...userPermissionOptions.filter(([permission]) => permission !== "engine.remote_command"),
                          ...userCreatePreset.preset.permissions
                            .filter((permission) => !userPermissionOptions.some(([key]) => key === permission))
                            .map((permission) => [permission, permission] as const)].map(([permission, label]) => (
                          <label className="user-device-option" key={permission}>
                            <input type="checkbox" checked={userCreatePreset.permissions.includes(permission)}
                              onChange={(event) => {
                                const checked = event.target.checked;
                                setUserCreatePreset((current) => current && ({
                                  ...current,
                                  permissions: checked ? [...current.permissions, permission] :
                                    current.permissions.filter((value) => value !== permission),
                                }));
                              }} />
                            <span><strong>{label}</strong></span>
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                </fieldset>
              )}
              <p className="user-password-notice">
                A conta será ativada imediatamente e não será enviado convite por email. Entregue a senha inicial por um canal seguro.
              </p>
              <p id="user-create-error" className="form-error" role="alert">{userCreateError}</p>
              {userCreatePartial && <p className="form-error" role="alert">{userCreatePartial}</p>}
              <div className="vehicle-form-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setUserCreateOpen(false);
                    setUserCreateError("");
                    setUserCreateDeviceIds([]);
                  }}
                  disabled={userCreateSaving}
                >
                  {userCreatePartial ? "Fechar" : "Cancelar"}
                </button>
                {!userCreatePartial && <button type="submit" className="primary-button" disabled={userCreateSaving || userCreatePresetLoading ||
                  (accessRoleCode === "developer" && userCreateRole === "owner" && !userCreateOrganizationId &&
                    (planOptionsLoading || Boolean(planOptionsError) || !activePlanOptions.length))}>
                  {userCreateSaving ? "Criando…" : "Criar utilizador"}
                </button>}
              </div>
            </form>
        </Drawer>
      )}
      {rolePresetsOpen && activeSection === "users" && effectivePermissions.includes("users.manage") &&
        (accessRoleCode === "owner" || accessRoleCode === "developer") && (
        <RolePresets role={accessRoleCode} organizations={organizations} options={userPermissionOptions.filter(([permission]) => permission !== "engine.remote_command")}
          onClose={() => setRolePresetsOpen(false)} />
      )}
      <ConfirmDialog
        open={Boolean(remoteCommandRequest)}
        title={remoteCommandRequest?.type === "engineStop"
          ? "Confirmar bloqueio remoto"
          : "Confirmar retoma do motor"}
        description={remoteCommandRequest?.type === "engineStop"
          ? "O bloqueio remoto só pode ser pedido com o veículo parado num local seguro. A aceitação do pedido não confirma a execução do relé."
          : "Confirme a retoma do motor e registe o motivo da operação."}
        confirmLabel={remoteCommandSaving ? "A enviar…" : remoteCommandRequest?.type === "engineStop" ? "Confirmar bloqueio" : "Confirmar desbloqueio"}
        destructive={remoteCommandRequest?.type === "engineStop"}
        confirmDisabled={remoteCommandSaving || remoteCommandReason.trim().length < 3}
        onConfirm={() => void confirmRemoteCommand()}
        onCancel={() => {
          if (remoteCommandSaving) return;
          setRemoteCommandRequest(null);
          setRemoteCommandReason("");
        }}
      >
        <dl className="remote-command-telemetry">
          <div><dt>Veículo</dt><dd>{commandDevice?.name || "Indisponível"}{commandDevice?.plate ? ` · ${commandDevice.plate}` : ""}</dd></div>
          <div><dt>Ignição na última posição</dt><dd>{commandIgnition === true || commandIgnition === "true" ? "Ligada" : commandIgnition === false || commandIgnition === "false" ? "Desligada" : "Sem dados"}</dd></div>
          <div><dt>Velocidade na última posição</dt><dd>{typeof commandPosition?.speed === "number" && Number.isFinite(commandPosition.speed) && commandPosition.speed >= 0 ? `${knotsToKilometersPerHour(commandPosition.speed).toFixed(1)} km/h` : "Sem dados"}</dd></div>
          <div><dt>Última posição GPS</dt><dd>{formatRelativeTime(commandPosition?.fixTime)}</dd></div>
        </dl>
        <label className="remote-command-reason">
          Motivo obrigatório
          <textarea
            value={remoteCommandReason}
            onChange={(event) => setRemoteCommandReason(event.target.value)}
            minLength={3}
            maxLength={500}
            rows={3}
            required
            disabled={remoteCommandSaving}
            placeholder="Descreva o motivo do comando"
          />
        </label>
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(confirmation)}
        title={confirmation?.title || ""}
        description={confirmation?.description || ""}
        confirmLabel={confirmation?.confirmLabel || "Confirmar"}
        destructive={confirmation?.destructive}
        onConfirm={() => resolveConfirmation(true)}
        onCancel={() => resolveConfirmation(false)}
      />
    </div>
  );
}
