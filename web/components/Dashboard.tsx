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
  Home,
  Info,
  LogOut,
  MapPinned,
  Menu,
  Navigation,
  Pause,
  Play,
  Power,
  Printer,
  RotateCcw,
  Route,
  Search,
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
import { getEngineStopBlockReason } from "../lib/engine-stop";
import { polygonAreaWkt } from "../lib/geofences";
import { getVehicleTelemetryFields } from "../lib/vehicle-telemetry";
import { getChangedProfileEmail } from "../lib/profile-email";
import { mergeDeviceUpdates } from "../lib/device-updates";
import {
  getVehicleState,
  isValidCoordinates,
  MAX_POSITION_AGE_MS,
  mergeLatestPositions,
} from "../lib/position-state";
import {
  countOpenOverviewAlerts,
  formatOfflineDuration,
  getOverviewAttentionVehicles,
  summarizeOverviewFleet,
} from "../lib/dashboard-overview";
import {
  buildTripReportCsv,
  filterTripReports,
  normalizeTripReports,
  summarizeTripReports,
  type TripReport,
  type TripReportDevice,
} from "../lib/trips";
import {
  InvalidPlaybackPayloadError,
  normalizePlaybackPoints,
  type PlaybackPoint,
} from "../lib/playback";
import { knotsToKilometersPerHour } from "../lib/units";
import VehicleQuickDetails, {
  type VehicleDisplayState,
  type VehicleTechnicalField,
} from "./VehicleQuickDetails";
import VehicleProfileView, { type VehicleProfileTab } from "./VehicleProfileView";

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
  speedLimitKmh?: number | null;
  deletedAt?: string | null;
  deletedBy?: string | null;
};

type VehicleType = "car" | "truck" | "bus" | "motorcycle" | "van";

const vehicleTypeOptions: Array<{ value: VehicleType; label: string }> = [
  { value: "car", label: "Automóvel" },
  { value: "truck", label: "Camião" },
  { value: "bus", label: "Autocarro" },
  { value: "motorcycle", label: "Motocicleta" },
  { value: "van", label: "Carrinha" },
];

function getVehicleType(device?: Pick<Device, "vehicleType" | "category"> | null): VehicleType {
  const type = device?.vehicleType || device?.category;
  return vehicleTypeOptions.find((option) => option.value === type)?.value || "car";
}

function getRoleLabel(role: string): string {
  switch (role) {
    case "developer":
      return "Programador";
    case "owner":
      return "Dono";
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

function InfoTip({ label, children }: { label: string; children: string }) {
  return (
    <details className="info-tip">
      <summary aria-label={label} title={label}>
        <Info size={15} aria-hidden="true" />
      </summary>
      <span className="info-tip-content">{children}</span>
    </details>
  );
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

function getMaputoWeekRange(now = new Date()) {
  const dayRange = getMaputoDayRange(now);
  const from = new Date(Date.parse(dayRange.from) - 6 * 24 * 60 * 60 * 1000);
  return {
    from: from.toISOString(),
    to: dayRange.to,
  };
}

type Position = {
  id: number;
  deviceId: number;
  fixTime: string;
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
  contact?: string | null;
  displayName: string | null;
  role: string;
  disabled: boolean;
  blockedUntil?: string | null;
  deletedAt?: string | null;
  deletionReason?: string | null;
  createdAt: string;
  deviceIds: number[];
  organizationId?: string | null;
  preset?: string | null;
  permissions?: string[];
  sensitivePermissions?: string[];
  playbackMaxDays?: number;
};

type AccountLifecycleDialog = {
  action: "block" | "delete";
  user: FleetUser;
};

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
  archived_at?: string | null;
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
  speed_limit_kmh?: number | null;
  vehicle_group_members?: Array<{ traccar_device_id: number }>;
};

function getVehicleDisplayState(
  position: Position | undefined,
  deviceStatus?: string,
): VehicleDisplayState {
  const state = getVehicleState(position, Date.now(), undefined, deviceStatus);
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
      return "Sem estado actual";
    default:
      return "Estado desconhecido";
  }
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
  organization_archived: "Organização arquivada",
  organization_plan_assigned: "Plano atribuído à organização",
  organization_plan_updated: "Plano da organização alterado",
  organization_restored: "Organização restaurada",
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
  vehicle_group_speed_limit_updated: "Limite de velocidade do grupo alterado",
  vehicle_group_updated: "Grupo de veículos atualizado",
  vehicle_speed_limit_updated: "Limite de velocidade do veículo alterado",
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
  const [alertTypeFilter, setAlertTypeFilter] = useState<
    "all" | "overspeed" | "geofence" | "harsh" | "alarm"
  >("all");
  const [alertStatusFilter, setAlertStatusFilter] = useState<
    "all" | "open" | "acknowledged" | "resolved"
  >("all");
  const [alertWorkspaceTab, setAlertWorkspaceTab] =
    useState<"events" | "rules">("events");
  const [alertRuleTargetType, setAlertRuleTargetType] =
    useState<"vehicle" | "group">("vehicle");
  const [alertRuleTargetId, setAlertRuleTargetId] = useState("");
  const [alertRuleValue, setAlertRuleValue] = useState("");
  const [alertRuleFormOpen, setAlertRuleFormOpen] = useState(false);
  const [alertRuleSaving, setAlertRuleSaving] = useState(false);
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
  const [accessOrganizationId, setAccessOrganizationId] = useState<string | null>(null);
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
  const [tripFiltersReady, setTripFiltersReady] = useState(false);
  const [customRangeNeedsApply, setCustomRangeNeedsApply] = useState(false);
  const [tripSearch, setTripSearch] = useState("");
  const [tripUserFilter, setTripUserFilter] = useState("all");
  const [trips, setTrips] = useState<TripReport[]>([]);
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
  const [fleetUsers, setFleetUsers] = useState<FleetUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersLoadError, setUsersLoadError] = useState("");
  const [userOverviewTarget, setUserOverviewTarget] = useState<FleetUser | null>(null);
  const [userOverviewAuditEntries, setUserOverviewAuditEntries] = useState<AuditEntry[]>([]);
  const [userOverviewAuditLoading, setUserOverviewAuditLoading] = useState(false);
  const [userOverviewAuditError, setUserOverviewAuditError] = useState("");
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationsLoadError, setOrganizationsLoadError] = useState("");
  const [organizationRefreshVersion, setOrganizationRefreshVersion] = useState(0);
  const [organizationActionId, setOrganizationActionId] = useState<string | null>(null);
  const [usersActiveTab, setUsersActiveTab] = useState<"users" | "organizations">("users");
  const [userStatusTab, setUserStatusTab] =
    useState<"active" | "blocked" | "deleted">("active");
  const [vehicleGroups, setVehicleGroups] = useState<VehicleGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsLoadError, setGroupsLoadError] = useState("");
  const [groupsRefreshVersion, setGroupsRefreshVersion] = useState(0);
  const [overviewGroupFilterId, setOverviewGroupFilterId] = useState("all");
  const [vehicleTab, setVehicleTab] = useState<"vehicles" | "groups">("vehicles");
  const [editingVehicleGroup, setEditingVehicleGroup] = useState<VehicleGroup | null>(null);
  const [vehicleGroupDeviceIds, setVehicleGroupDeviceIds] = useState<number[]>([]);
  const [vehicleProfileTab, setVehicleProfileTab] =
    useState<VehicleProfileTab>("summary");
  const [organizationCreateOpen, setOrganizationCreateOpen] = useState(false);
  const [organizationCreateSaving, setOrganizationCreateSaving] = useState(false);
  const [organizationCreateError, setOrganizationCreateError] = useState("");
  const [userCreateOpen, setUserCreateOpen] = useState(false);
  const [userCreateSaving, setUserCreateSaving] = useState(false);
  const [userCreateError, setUserCreateError] = useState("");
  const [userCreateDeviceIds, setUserCreateDeviceIds] = useState<number[]>([]);
  const [userCreateRole, setUserCreateRole] = useState<"owner" | "manager">("manager");
  const [userCreateTab, setUserCreateTab] = useState<"user" | "permissions">("user");
  const [userCreatePreset, setUserCreatePreset] = useState("operacional");
  const [userCreatePlaybackMaxDays, setUserCreatePlaybackMaxDays] = useState(0);
  const [vehicleFormOpen, setVehicleFormOpen] = useState(false);
  const [vehicleFormSaving, setVehicleFormSaving] = useState(false);
  const [vehicleFormError, setVehicleFormError] = useState("");
  const [vehicleEditError, setVehicleEditError] = useState("");
  const [userEditError, setUserEditError] = useState("");
  const [userPermissionsError, setUserPermissionsError] = useState("");
  const [geofences, setGeofences] = useState<Geofence[]>([]);
  const [geofencesLoading, setGeofencesLoading] = useState(false);
  const [geofenceLoadError, setGeofenceLoadError] = useState("");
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
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [accountDrawerOpen, setAccountDrawerOpen] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState("");
  const [profileEmailInput, setProfileEmailInput] = useState("");
  const [profileContactInput, setProfileContactInput] = useState("");
  const [profileWhatsAppInput, setProfileWhatsAppInput] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [accountPassword, setAccountPassword] = useState("");
  const [accountPasswordConfirmation, setAccountPasswordConfirmation] = useState("");
  const [accountSaving, setAccountSaving] = useState(false);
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
  const notificationWrapRef = useRef<HTMLDivElement>(null);
  const profileWrapRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeSidebarButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarTouchStartRef = useRef<number | null>(null);
  const confirmationResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const tripLoadRequestRef = useRef(0);
  const [notificationChannels, setNotificationChannels] = useState({
    inApp: true,
    browser: true,
    email: false,
    whatsapp: false,
  });
  const [editingUser, setEditingUser] = useState<FleetUser | null>(null);
  const [userEditTab, setUserEditTab] = useState<"user" | "permissions">("user");
  const [accountLifecycleDialog, setAccountLifecycleDialog] =
    useState<AccountLifecycleDialog | null>(null);
  const [accountLifecycleSaving, setAccountLifecycleSaving] = useState(false);
  const [accountLifecycleError, setAccountLifecycleError] = useState("");
  const [blockDurationDays, setBlockDurationDays] = useState("7");
  const [blockIndefinite, setBlockIndefinite] = useState(false);
  const [deletionReason, setDeletionReason] = useState("");
  const [accountActionUserId, setAccountActionUserId] = useState<string | null>(null);
  const [editingVehicle, setEditingVehicle] = useState<Device | null>(null);
  const [viewingVehicle, setViewingVehicle] = useState<Device | null>(null);
  const [vehicleActionMenu, setVehicleActionMenu] =
    useState<VehicleActionMenuState | null>(null);
  const vehicleActionMenuRef = useRef<HTMLDivElement>(null);
  const vehicleActionTriggerRefs = useRef(new Map<number, HTMLButtonElement>());
  const tripUserDeviceIds = useMemo(() => {
    if (tripUserFilter === "all") return undefined;
    return fleetUsers.find((user) => user.id === tripUserFilter)?.deviceIds ?? [];
  }, [fleetUsers, tripUserFilter]);
  const visibleTrips = useMemo(
    () => filterTripReports(trips, devices, {
      search: tripSearch,
      deviceIds: tripUserDeviceIds,
    }),
    [devices, tripSearch, tripUserDeviceIds, trips],
  );
  const tripSummary = useMemo(
    () => summarizeTripReports(visibleTrips),
    [visibleTrips],
  );
  const tripReportDevices = useMemo(
    () => new Map<number, TripReportDevice>(
      devices.map((device) => [device.id, device]),
    ),
    [devices],
  );
  const tripDeviceIdsSignature = useMemo(
    () => devices.map((device) => device.id).sort((a, b) => a - b).join(","),
    [devices],
  );
  const tripUserOptions = useMemo(() => {
    const accessibleDeviceIds = new Set(devices.map((device) => device.id));
    return fleetUsers.filter((user) =>
      user.deviceIds.some((deviceId) => accessibleDeviceIds.has(deviceId)),
    );
  }, [devices, fleetUsers]);
  const canFilterTripsByUser =
    (accessRoleCode === "developer" || accessRoleCode === "owner") &&
    hasAccess("users.manage");
  const selectedTripUser = fleetUsers.find((user) => user.id === tripUserFilter);
  const tripReportScopeLabel = tripUserFilter === "all"
    ? tripSearch.trim()
      ? "Veículos filtrados"
      : "Todos os veículos acessíveis"
    : `Utilizador: ${selectedTripUser?.displayName || selectedTripUser?.email ||
      "selecionado"}`;

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem("fleet-trip-period");
      if (stored) {
        const parsed: unknown = JSON.parse(stored);
        if (parsed && typeof parsed === "object") {
          const value = parsed as {
            period?: unknown;
            customFrom?: unknown;
            customTo?: unknown;
          };
          if (["today", "week", "month", "custom"].includes(String(value.period))) {
            setTripPeriod(value.period as "today" | "week" | "month" | "custom");
          }
          if (typeof value.customFrom === "string" &&
              /^\d{4}-\d{2}-\d{2}$/.test(value.customFrom) &&
              Number.isFinite(Date.parse(`${value.customFrom}T00:00:00Z`))) {
            setCustomFrom(value.customFrom);
          }
          if (typeof value.customTo === "string" &&
              /^\d{4}-\d{2}-\d{2}$/.test(value.customTo) &&
              Number.isFinite(Date.parse(`${value.customTo}T00:00:00Z`))) {
            setCustomTo(value.customTo);
          }
        }
      }
    } catch (error) {
      console.error("Could not restore the selected trip period.", error);
    } finally {
      setTripFiltersReady(true);
    }
  }, []);

  useEffect(() => {
    if (!tripFiltersReady || (tripPeriod === "custom" && customRangeNeedsApply)) return;
    try {
      window.sessionStorage.setItem("fleet-trip-period", JSON.stringify({
        period: tripPeriod,
        customFrom,
        customTo,
      }));
    } catch (error) {
      console.error("Could not persist the selected trip period.", error);
    }
  }, [
    customFrom,
    customRangeNeedsApply,
    customTo,
    tripFiltersReady,
    tripPeriod,
  ]);

  useEffect(() => {
    if (!accessLoaded || accessRoleCode === "developer") return;
    const canUsePlayback = hasAccess("playback.view") && playbackMaxDays > 0;
    const monthPlaybackDays = new Date(
      Date.now() + 2 * 60 * 60 * 1000,
    ).getUTCDate();
    const periodAllowed = tripPeriod === "week"
      ? canUsePlayback && playbackMaxDays >= 7
      : tripPeriod === "month"
        ? canUsePlayback && playbackMaxDays >= monthPlaybackDays
        : tripPeriod === "custom"
          ? canUsePlayback
          : true;
    if (!periodAllowed) selectTripPeriod("today");
  }, [
    accessLoaded,
    accessRoleCode,
    effectivePermissions,
    playbackMaxDays,
    tripPeriod,
  ]);

  useEffect(() => {
    if (tripUserFilter !== "all" &&
        !tripUserOptions.some((user) => user.id === tripUserFilter)) {
      setTripUserFilter("all");
    }
  }, [tripUserFilter, tripUserOptions]);

  useEffect(() => {
    if (!selectedTrip || visibleTrips.includes(selectedTrip)) return;
    setSelectedTrip(null);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripStops([]);
  }, [selectedTrip, visibleTrips]);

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
  const recentOverviewTrips = useMemo(
    () => overviewTrips
      .filter((trip) => trip.valid)
      .slice()
      .sort((left, right) => Date.parse(right.endTime) - Date.parse(left.endTime))
      .slice(0, 4),
    [overviewTrips],
  );
  const overviewStatusSegments = [
    { label: "Em movimento", count: overviewFleetCounts.moving, color: "#16A34A" },
    { label: "Parado", count: overviewFleetCounts.parked, color: "#1E3A8A" },
    { label: "Ocioso", count: overviewFleetCounts.idle, color: "#D97706" },
    { label: "Sem estado fiável", count: overviewFleetCounts.unavailable, color: "#A1A1AA" },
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

  function showFeedback(kind: "success" | "error" | "info", message: string) {
    setActionFeedback({ kind, message });
  }

  function closeSelectedTrip() {
    tripLoadRequestRef.current += 1;
    setSelectedTrip(null);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripStops([]);
  }

  useEffect(() => {
    if (!actionFeedback) return;
    const timeout = window.setTimeout(() => setActionFeedback(null), 5000);
    const dismissOutside = (event: Event) => {
      const toast = actionFeedbackRef.current;
      if (toast && event.target instanceof Node && !toast.contains(event.target)) {
        setActionFeedback(null);
      }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOutside);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOutside);
    };
  }, [actionFeedback]);

  useEffect(() => {
    if (activeSection !== "trips" || !selectedTrip) return;
    const keepSummaryOpen = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          ".trip-item, .trip-playback-controls, .selected-trip-details, .trip-stops-list, .trip-map-panel",
        )
      ) return;
      closeSelectedTrip();
    };
    document.addEventListener("pointerdown", keepSummaryOpen);
    return () => document.removeEventListener("pointerdown", keepSummaryOpen);
  }, [activeSection, selectedTrip]);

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
    if (!canManageUsers()) return;
    setUserCreateError("");
    setUserCreateDeviceIds([]);
    setUserCreateRole("manager");
    setUserCreateTab("user");
    setUserCreatePreset("operacional");
    setUserCreatePlaybackMaxDays(0);
    setUserCreateOpen(true);
  }

  function hasAccess(permission: string) {
    return accessRoleCode === "developer" ||
      effectivePermissions.includes(permission);
  }

  function canManageUsers() {
    return (accessRoleCode === "developer" || accessRoleCode === "owner") &&
      hasAccess("users.manage");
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

  async function saveOwnProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setProfileSaving(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const session = sessionData.session;
      const token = session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!session || !token || !baseUrl) throw new Error("Sessão ou API indisponível.");
      const changedEmail = getChangedProfileEmail(
        session.user.email,
        profileEmailInput,
      );

      const profileResponse = await fetch(`${baseUrl}/api/access/me/profile`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ displayName: profileNameInput.trim() }),
      });
      if (!profileResponse.ok) {
        throw new Error(await apiFailureMessage(profileResponse, "Não foi possível editar o perfil."));
      }

      const metadataResponse = await supabase.auth.updateUser({
        ...(changedEmail ? { email: changedEmail } : {}),
        data: {
          contact: profileContactInput.trim() || null,
          whatsapp: profileWhatsAppInput.trim() || null,
        },
      });
      if (metadataResponse.error) throw metadataResponse.error;

      setAccessRole(profileNameInput.trim());
      setProfileDrawerOpen(false);
      showFeedback(
        "success",
        changedEmail
          ? "Perfil atualizado. Confirme o novo email antes da alteração ficar ativa."
          : "Perfil atualizado.",
      );
    } catch (error) {
      showFeedback("error", error instanceof Error ? error.message : "Não foi possível editar o perfil.");
    } finally {
      setProfileSaving(false);
    }
  }

  async function changeOwnPassword() {
    if (!supabase) return;
    if (accountPassword.length < 12) {
      showFeedback("error", "A password deve ter pelo menos 12 caracteres.");
      return;
    }
    if (accountPassword !== accountPasswordConfirmation) {
      showFeedback("error", "A confirmação da password não coincide.");
      return;
    }
    setAccountSaving(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) throw new Error("Sessão ou API indisponível.");
      const response = await fetch(`${baseUrl}/api/access/me/password`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password: accountPassword }),
      });
      if (!response.ok) {
        throw new Error(await apiFailureMessage(response, "Não foi possível alterar a password."));
      }
      setAccountPassword("");
      setAccountPasswordConfirmation("");
      showFeedback("success", "Password alterada e sessões revogadas.");
      setAccountDrawerOpen(false);
    } catch (error) {
      showFeedback("error", error instanceof Error ? error.message : "Não foi possível alterar a password.");
    } finally {
      setAccountSaving(false);
    }
  }

  async function revokeOwnSessions() {
    if (!supabase) return;
    setAccountSaving(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) throw new Error("Sessão ou API indisponível.");
      const response = await fetch(`${baseUrl}/api/access/me/revoke-sessions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        throw new Error(await apiFailureMessage(response, "Não foi possível terminar as sessões."));
      }
      showFeedback("success", "Todas as sessões observadas foram revogadas.");
    } catch (error) {
      showFeedback("error", error instanceof Error ? error.message : "Não foi possível terminar as sessões.");
    } finally {
      setAccountSaving(false);
    }
  }

  function navigateToSection(
    section: typeof activeSection,
    params?: {
      filtro?: "moving" | "parked" | "idle" | "offline" | "incomplete" | "audit";
      periodo?: "week";
      tipo?: "overspeed" | "geofence" | "harsh" | "alarm";
    },
  ) {
    setViewingVehicle(null);
    setActiveSection(section);
    const url = new URL(window.location.href);
    for (const key of ["filtro", "periodo", "tipo"]) {
      url.searchParams.delete(key);
    }
    if (params) {
      if (params.filtro) url.searchParams.set("filtro", params.filtro);
      if (params.periodo) url.searchParams.set("periodo", params.periodo);
      if (params.tipo) url.searchParams.set("tipo", params.tipo);
      window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    } else {
      window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    }
    closeSidebar();
  }

  function openVehicleProfile(device: Device) {
    if (!hasAccess("vehicles.view")) return;
    setSelectedDeviceId(device.id);
    setVehicleProfileTab("summary");
    setViewingVehicle(device);
  }

  function openAlertRuleEditor(
    targetType: "vehicle" | "group",
    targetId: string,
    currentLimit: number | null,
  ) {
    if (
      (targetType === "vehicle" && !hasAccess("vehicles.edit")) ||
      (targetType === "group" && !hasAccess("groups.edit")) ||
      !hasAccess("alerts.view")
    ) return;
    setAlertRuleTargetType(targetType);
    setAlertRuleTargetId(targetId);
    setAlertRuleValue(currentLimit === null ? "" : String(currentLimit));
    setAlertRuleFormOpen(true);
    setAlertWorkspaceTab("rules");
    navigateToSection("alerts");
  }

  function openAlertRuleForDevice(device: Device) {
    const group = vehicleGroups.find((item) =>
      item.vehicle_group_members?.some((member) =>
        member.traccar_device_id === device.id,
      ),
    );
    if (
      device.speedLimitKmh !== null &&
      device.speedLimitKmh !== undefined &&
      hasAccess("vehicles.edit")
    ) {
      openAlertRuleEditor("vehicle", String(device.id), device.speedLimitKmh);
    } else if (group && hasAccess("groups.edit")) {
      openAlertRuleEditor("group", group.id, group.speed_limit_kmh ?? null);
    } else if (hasAccess("vehicles.edit")) {
      openAlertRuleEditor("vehicle", String(device.id), null);
    }
  }

  async function saveSpeedLimitRule(removeLimit = false) {
    if (!supabase) return;
    if (
      (alertRuleTargetType === "vehicle" && !hasAccess("vehicles.edit")) ||
      (alertRuleTargetType === "group" && !hasAccess("groups.edit"))
    ) {
      showFeedback("error", "Não tem permissão para alterar esta regra.");
      return;
    }

    const parsedDeviceId = alertRuleTargetType === "vehicle"
      ? Number(alertRuleTargetId)
      : null;
    const parsedLimit = alertRuleValue.trim() === ""
      ? null
      : Number(alertRuleValue);
    if (
      alertRuleTargetId.length === 0 ||
      (alertRuleTargetType === "vehicle" &&
        (!Number.isSafeInteger(parsedDeviceId) || Number(parsedDeviceId) <= 0)) ||
      (!removeLimit &&
        (parsedLimit === null ||
          !Number.isInteger(parsedLimit) ||
          parsedLimit < 1 ||
          parsedLimit > 300))
    ) {
      showFeedback("error", "Escolha um veículo ou grupo e indique um limite inteiro entre 1 e 300 km/h.");
      return;
    }

    setAlertRuleSaving(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        throw new Error("A sessão ou a configuração da API está indisponível.");
      }

      const endpoint = alertRuleTargetType === "vehicle"
        ? `${baseUrl}/api/devices/${parsedDeviceId}`
        : `${baseUrl}/api/groups/${encodeURIComponent(alertRuleTargetId)}`;
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ speedLimitKmh: removeLimit ? null : parsedLimit }),
      });
      if (!response.ok) {
        throw new Error(await apiFailureMessage(
          response,
          "Não foi possível guardar a regra de velocidade.",
        ));
      }

      const updatedLimit = removeLimit ? null : parsedLimit;
      const savedRule: unknown = await response.json();
      const limitField = alertRuleTargetType === "vehicle"
        ? "speedLimitKmh"
        : "speed_limit_kmh";
      if (
        typeof savedRule !== "object" ||
        savedRule === null ||
        Array.isArray(savedRule) ||
        !Object.prototype.hasOwnProperty.call(savedRule, limitField) ||
        (savedRule as Record<string, unknown>)[limitField] !== updatedLimit
      ) {
        throw new Error(
          "A API não confirmou o limite guardado. A versão da API em uso pode estar desactualizada; a regra não foi confirmada.",
        );
      }

      if (alertRuleTargetType === "vehicle" && parsedDeviceId !== null) {
        setDevices((current) => current.map((device) =>
          device.id === parsedDeviceId
            ? { ...device, speedLimitKmh: updatedLimit }
            : device,
        ));
        setViewingVehicle((current) => current?.id === parsedDeviceId
          ? { ...current, speedLimitKmh: updatedLimit }
          : current);
        setEditingVehicle((current) => current?.id === parsedDeviceId
          ? { ...current, speedLimitKmh: updatedLimit }
          : current);
      } else {
        setVehicleGroups((current) => current.map((group) =>
          group.id === alertRuleTargetId
            ? { ...group, speed_limit_kmh: updatedLimit }
            : group,
        ));
      }
      setAlertRuleValue(updatedLimit === null ? "" : String(updatedLimit));
      setAlertRuleFormOpen(false);
      showFeedback(
        "success",
        removeLimit
          ? "Limite removido; será aplicado o limite herdado ou o padrão Traccar."
          : "Regra de excesso de velocidade guardada.",
      );
    } catch (error) {
      showFeedback(
        "error",
        error instanceof Error ? error.message : "Não foi possível guardar a regra.",
      );
    } finally {
      setAlertRuleSaving(false);
    }
  }

  function openUserOverview(user: FleetUser) {
    if (!canManageUsers()) return;
    setUserOverviewAuditEntries([]);
    setUserOverviewAuditError("");
    setUserOverviewTarget(user);
  }

  function openVehicleFromUserOverview(device: Device) {
    if (!hasAccess("vehicles.view")) return;
    setUserOverviewTarget(null);
    navigateToSection("vehicles");
    openVehicleProfile(device);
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
    setDevices([]);
    setPositions([]);
    setSelectedDeviceId(undefined);
    setAccessRole("Não disponível");
    setAccessRoleCode("");
    setAccessOrganizationId(null);
    setAccessLoaded(false);
    setAccessDeviceIds([]);
    setEffectivePermissions([]);
    setPlanCode(null);
    setAccessBlockedReason(null);
    setPlanOptions([]);
    setPlanOptionsLoading(false);
    setPlanOptionsError("");
    setOrganizations([]);
    setOrganizationsLoadError("");
    setVehicleGroups([]);
    setGroupsLoadError("");
    setOverviewGroupFilterId("all");
    setAlerts([]);
    setAlertsLoadError("");
    setTrips([]);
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
    setAlertsLoadError("");
    setDataWarning("");
    setLastDataUpdatedAt(null);
    setActionFeedback(null);
  }

  useEffect(() => {
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (notificationWrapRef.current &&
          !notificationWrapRef.current.contains(event.target)) {
        setNotificationOpen(false);
      }
      if (profileWrapRef.current &&
          !profileWrapRef.current.contains(event.target)) {
        setProfileMenuOpen(false);
      }
      document.querySelectorAll<HTMLDetailsElement>(".info-tip[open]").forEach((tip) => {
        if (!tip.contains(event.target as Node)) tip.open = false;
      });
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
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
    if (!supabase || !sessionReady) return;

    const loadAccess = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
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
          organizationId?: string | null;
          deviceIds?: number[];
          effectivePermissions?: string[];
          planCode?: string | null;
          playbackMaxDays?: number;
          accessBlockedReason?: string | null;
        };
        setAccessRole(access.displayName || access.role);
        setAccessRoleCode(access.role);
        setAccessOrganizationId(access.organizationId || null);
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
        setDevices(deviceList);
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
    const params = new URLSearchParams(window.location.search);
    const queryDeviceId = Number(params.get("vehicle"));
    if (Number.isSafeInteger(queryDeviceId) && queryDeviceId > 0) {
      setSelectedDeviceId(queryDeviceId);
      setMapFocusRequest((request) => request + 1);
    }
    if (params.get("section") === "map" && hasAccess("map.view")) {
      setActiveSection("map");
    }
    const vehicleFilter = params.get("filtro");
    if (vehicleFilter && hasAccess("vehicles.view")) {
      if (vehicleFilter === "incomplete") {
        setVehicleIncompleteOnly(true);
        setVehicleListStateFilter("all");
        setShowDeletedVehicles(false);
        setVehicleTab("vehicles");
        setActiveSection("vehicles");
      } else if (["moving", "parked", "idle", "offline"].includes(vehicleFilter)) {
        setVehicleIncompleteOnly(false);
        setVehicleListStateFilter(
          vehicleFilter as "moving" | "parked" | "idle" | "offline",
        );
        setShowDeletedVehicles(false);
        setVehicleTab("vehicles");
        setActiveSection("vehicles");
      }
    }
    if (params.get("periodo") === "week" && hasAccess("trips.view")) {
      if (hasAccess("playback.view") && (unlimitedTripHistory || playbackMaxDays >= 7)) {
        setTripPeriod("week");
        setActiveSection("trips");
      } else {
        showFeedback("error", "Sem permissão histórica suficiente para abrir os últimos 7 dias.");
        setActiveSection("overview");
      }
    }
    const alertType = params.get("tipo");
    if (alertType && ["overspeed", "geofence", "harsh", "alarm"].includes(alertType)) {
      if (hasAccess("alerts.view")) {
        setAlertTypeFilter(
          alertType as "overspeed" | "geofence" | "harsh" | "alarm",
        );
        setAlertStatusFilter("open");
        setActiveSection("alerts");
      } else {
        showFeedback("error", "Sem permissão para consultar alertas.");
        setActiveSection("overview");
      }
    }
    if (vehicleFilter === "audit" && hasAccess("audit.view")) {
      setActiveSection("audit");
    } else if (vehicleFilter === "audit") {
      showFeedback("error", "Sem permissão para consultar a auditoria.");
      setActiveSection("overview");
    }
  }, [accessLoaded, effectivePermissions, sessionReady]);

  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      setVehicleListStateFilter("all");
      setVehicleIncompleteOnly(false);
      setAlertTypeFilter("all");
      setAlertStatusFilter("all");

      const vehicleFilter = params.get("filtro");
      if (vehicleFilter === "incomplete" && hasAccess("vehicles.view")) {
        setVehicleListStateFilter("all");
        setVehicleIncompleteOnly(true);
        setVehicleTab("vehicles");
        setActiveSection("vehicles");
      } else if (
        ["moving", "parked", "idle", "offline"].includes(vehicleFilter || "") &&
        hasAccess("vehicles.view")
      ) {
        setVehicleListStateFilter(
          vehicleFilter as "moving" | "parked" | "idle" | "offline",
        );
        setVehicleTab("vehicles");
        setActiveSection("vehicles");
      } else if (params.get("periodo") === "week" && hasAccess("trips.view")) {
        setTripPeriod("week");
        setActiveSection("trips");
      } else {
        const alertType = params.get("tipo");
        if (alertType && ["overspeed", "geofence", "harsh", "alarm"].includes(alertType) &&
          hasAccess("alerts.view")) {
          setAlertTypeFilter(
            alertType as "overspeed" | "geofence" | "harsh" | "alarm",
          );
          setAlertStatusFilter("open");
          setActiveSection("alerts");
        } else if (vehicleFilter === "audit" && hasAccess("audit.view")) {
          setActiveSection("audit");
        } else if (![...params.keys()].some((key) =>
          ["filtro", "periodo", "tipo"].includes(key),
        )) {
          setTripPeriod("today");
          setActiveSection("overview");
        }
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [accessLoaded, accessRoleCode, effectivePermissions]);

  useEffect(() => {
    if (!supabase || !sessionReady || !accessLoaded || !hasAccess("map.view")) {
      return;
    }

    const controller = new AbortController();
    let reconnectTimer: number | undefined;
    let liveRateLimited = false;

    const connectLive = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) return;

        const response = await fetch(`${baseUrl}/api/live`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "text/event-stream",
          },
          signal: controller.signal,
        });
        if (response.status === 429) {
          liveRateLimited = true;
          console.warn("Live feed is rate limited; REST polling remains active.");
          return;
        }
        if (!response.ok || !response.body) return;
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
              continue;
            }

            if (message.accessChanged) {
              window.location.reload();
              return;
            }
            if (message.accessRevoked) {
              clearSessionData();
              setAuthError("O acesso desta conta foi revogado. Contacte o administrador.");
              const { error } = await supabase.auth.signOut();
              if (error) console.error("Sign out after access revocation failed:", error.message);
              setSessionReady(false);
              return;
            }

            if (message.devices?.length) {
              setDevices((current) => mergeDeviceUpdates(
                current,
                message.devices || [],
              ));
            }

            if (message.positions?.length) {
              setPositions((current) =>
                mergeLatestPositions(current, message.positions || []),
              );
            }

            if (message.events?.length && "Notification" in window) {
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
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn(
            "A ligação em tempo real foi interrompida; a actualização periódica mantém-se activa.",
            error,
          );
        }
      }
    };

    const reconnectLive = () => {
      if (controller.signal.aborted || liveRateLimited) return;
      reconnectTimer = window.setTimeout(() => {
        void connectLive().finally(reconnectLive);
      }, 3000);
    };

    void connectLive().finally(reconnectLive);
    return () => {
      controller.abort();
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    };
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
      showFeedback("error", "Este navegador não suporta notificações.");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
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
    if (!supabase) return;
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

  async function changeOrganizationArchiveState(organization: Organization) {
    if (
      !supabase ||
      (accessRoleCode !== "developer" && accessRoleCode !== "owner") ||
      organizationActionId === organization.id
    ) return;

    const shouldArchive = !organization.archived_at;
    const confirmed = await requestConfirmation({
      title: shouldArchive ? "Arquivar organização" : "Restaurar organização",
      description: shouldArchive
        ? `A organização ${organization.name} será arquivada. Os dados e as organizações-filhas serão mantidos, mas o acesso da árvore ficará bloqueado até restaurar esta organização.`
        : `A organização ${organization.name} será restaurada e poderá voltar a permitir acesso à sua árvore.`,
      confirmLabel: shouldArchive ? "Arquivar" : "Restaurar",
    });
    if (!confirmed) return;

    setOrganizationActionId(organization.id);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        showFeedback("error", "A sessão ou a configuração da API está indisponível.");
        return;
      }

      const action = shouldArchive ? "archive" : "restore";
      const response = await fetch(
        `${baseUrl}/api/organizations/${organization.id}/${action}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!response.ok) {
        showFeedback(
          "error",
          await apiFailureMessage(response, "Não foi possível alterar o estado da organização."),
        );
        return;
      }

      const updatedOrganization = (await response.json()) as Organization;
      setOrganizations((current) => current.map((item) =>
        item.id === organization.id ? { ...item, ...updatedOrganization } : item,
      ));
      showFeedback(
        "success",
        shouldArchive
          ? "Organização arquivada; os dados foram preservados."
          : "Organização restaurada.",
      );
    } catch {
      showFeedback("error", "Falha de comunicação ao alterar a organização.");
    } finally {
      setOrganizationActionId(null);
    }
  }

  async function createVehicleGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const organizationId = String(formData.get("groupOrganization") || "");
    const name = String(formData.get("groupName") || "").trim();
    const deviceIds = formData.getAll("groupDeviceIds")
      .map((value) => Number(String(value)))
      .filter((deviceId) => Number.isInteger(deviceId) && deviceId > 0);
    if (!organizationId || !name) return;
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      showFeedback("error", "A sessão ou a configuração da API está indisponível.");
      return;
    }
    try {
      const response = await fetch(`${baseUrl}/api/groups`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          organizationId,
          name,
          description: String(formData.get("groupDescription") || "").trim() || undefined,
          deviceIds,
        }),
      });
      if (!response.ok) {
        showFeedback("error", await apiFailureMessage(response, "Não foi possível criar o grupo"));
        return;
      }
      const group = (await response.json()) as VehicleGroup;
      setVehicleGroups((current) => [
        ...current,
        {
          ...group,
          vehicle_group_members: deviceIds.map((traccar_device_id) => ({ traccar_device_id })),
        },
      ]);
      form.reset();
      showFeedback("success", "Grupo criado.");
    } catch {
      showFeedback("error", "Falha de comunicação ao criar o grupo.");
    }
  }

  async function saveVehicleGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !editingVehicleGroup) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("editGroupName") || "").trim();
    const description = String(form.get("editGroupDescription") || "").trim();
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      showFeedback("error", "A sessão ou a configuração da API está indisponível.");
      return;
    }
    try {
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };
      const nameResponse = await fetch(
        `${baseUrl}/api/groups/${editingVehicleGroup.id}`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({ name, description }),
        },
      );
      if (!nameResponse.ok) {
        showFeedback("error", await apiFailureMessage(nameResponse, "Não foi possível editar o grupo"));
        return;
      }
      const devicesResponse = await fetch(
        `${baseUrl}/api/groups/${editingVehicleGroup.id}/devices`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({ deviceIds: vehicleGroupDeviceIds }),
        },
      );
      if (!devicesResponse.ok) {
        showFeedback("error", await apiFailureMessage(devicesResponse, "Não foi possível atualizar os veículos"));
        return;
      }
      setGroupsRefreshVersion((version) => version + 1);
      setEditingVehicleGroup(null);
      setVehicleGroupDeviceIds([]);
      showFeedback("success", "Grupo atualizado.");
    } catch {
      showFeedback("error", "Falha de comunicação ao editar o grupo.");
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
      const startOfSelectedDay = new Date(`${customFrom}T00:00:00+02:00`);
      const endOfSelectedDay = new Date(`${customTo}T23:59:59+02:00`);
      if (!Number.isFinite(startOfSelectedDay.getTime()) ||
          !Number.isFinite(endOfSelectedDay.getTime())) {
        showFeedback("error", "O intervalo personalizado contém uma data inválida.");
        return null;
      }
      return {
        from: startOfSelectedDay.toISOString(),
        to: new Date(Math.min(endOfSelectedDay.getTime(), Date.now())).toISOString(),
      };
    }
    return null;
  }

  function selectTripPeriod(period: "today" | "week" | "month" | "custom") {
    setTripPeriod(period);
    setCustomRangeNeedsApply(false);
  }

  async function loadTrips() {
    const requestId = ++tripLoadRequestRef.current;
    const profileDeviceId = viewingVehicle?.id ?? selectedDevice?.id;
    const deviceIds = activeSection === "trips"
      ? [...new Set(devices.map((device) => device.id))].sort((a, b) => a - b)
      : profileDeviceId
        ? [profileDeviceId]
        : [];
    if (!supabase || deviceIds.length === 0) {
      setTrips([]);
      setTripsLoading(false);
      setTripsLoadError("");
      setSelectedTrip(null);
      setTripRoute([]);
      setTripStops([]);
      return;
    }
    const range = getTripRange();
    if (!range) return;
    setTripsLoading(true);
    setTripsLoadError("");
    setSelectedTrip(null);
    setTripRoute([]);
    setTripPlaybackIndex(0);
    setTripPlaybackPlaying(false);
    setTripStops([]);

    try {
      const { data } = await supabase.auth.getSession();
      if (requestId !== tripLoadRequestRef.current) return;
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        const message = "A sessão ou a configuração da API está indisponível.";
        setTrips([]);
        setTripsLoadError(message);
        showFeedback("error", message);
        return;
      }

      const reports: TripReport[] = [];
      for (let offset = 0; offset < deviceIds.length; offset += 4) {
        const batch = deviceIds.slice(offset, offset + 4);
        const batchReports = await Promise.all(batch.map(async (deviceId) => {
          const params = new URLSearchParams({
            deviceId: String(deviceId),
            from: range.from,
            to: range.to,
          });
          const response = await fetch(
            `${baseUrl}/api/reports/trips?${params.toString()}`,
            {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            },
          );
          if (!response.ok) {
            throw new Error(await apiFailureMessage(
              response,
              "Não foi possível carregar as viagens",
            ));
          }
          const report: unknown = await response.json();
          if (!Array.isArray(report)) {
            throw new Error("O relatório devolveu um formato de viagens inesperado.");
          }
          return normalizeTripReports(report);
        }));
        if (requestId !== tripLoadRequestRef.current) return;
        reports.push(...batchReports.flat());
      }

      if (requestId !== tripLoadRequestRef.current) return;
      setTrips(reports);
    } catch (error) {
      if (requestId !== tripLoadRequestRef.current) return;
      setTrips([]);
      const message = error instanceof Error
        ? error.message
        : "Falha de comunicação ao carregar as viagens.";
      setTripsLoadError(message);
      showFeedback("error", message);
    } finally {
      if (requestId === tripLoadRequestRef.current) setTripsLoading(false);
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
      showFeedback("error", "Defina a área da geocerca no mapa antes de guardar.");
      return;
    }
    if (!payload.deviceIds.length) {
      showFeedback("error", "Atribua a geocerca a pelo menos um veículo para que possa gerar eventos.");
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
    if (!supabase) return;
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
    const activeOrganizations = organizations.filter((organization) =>
      !organization.archived_at
    );
    const requiresExplicitOrganization = accessRoleCode === "developer" ||
      (accessRoleCode === "owner" && organizations.length > 1);
    const selectedOrganizationId = String(form.get("organizationId") || "").trim();
    const organizationId = selectedOrganizationId ||
      (!requiresExplicitOrganization && accessRoleCode === "owner" &&
          activeOrganizations.length === 1
        ? activeOrganizations[0].id
        : "");
    if (
      !organizationId ||
      !activeOrganizations.some((organization) => organization.id === organizationId)
    ) {
      setUserCreateError(
        activeOrganizations.length === 0
          ? accessRoleCode === "owner"
            ? "A sua conta não está associada a uma organização activa. Contacte o Programador."
            : "Não há organizações activas disponíveis. Crie ou restaure uma antes de criar utilizadores."
          : "Escolha uma organização activa para o novo utilizador.",
      );
      setUserCreateSaving(false);
      return;
    }

    const payload = {
      email: String(form.get("email") || "").trim().toLowerCase(),
      password,
      displayName: String(form.get("displayName") || "").trim(),
      role: String(form.get("role") || "manager"),
      organizationId,
      deviceIds,
      preset: String(form.get("preset") || "") || null,
      permissions: form.getAll("permissions").map(String),
      sensitivePermissions: form.getAll("sensitivePermissions").map(String),
      playbackMaxDays: Number(form.get("playbackMaxDays")),
    };
    if (
      !Number.isInteger(payload.playbackMaxDays) ||
      payload.playbackMaxDays < 0 ||
      payload.playbackMaxDays > 365
    ) {
      setUserCreateError("O limite de reprodução deve ser um número entre 0 e 365 dias.");
      setUserCreateSaving(false);
      return;
    }

    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
      if (!token || !baseUrl) {
        setUserCreateError("A sessão ou a configuração da API está indisponível.");
        return;
      }

      const response = await fetch(`${baseUrl}/api/access/users`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setUserCreateError(await apiFailureMessage(response, "Não foi possível criar o utilizador"));
        return;
      }

      const created = await response.json() as {
        id: string;
        email: string;
        displayName: string;
        role: string;
        deviceIds: number[];
        organizationId: string;
        preset: string | null;
        permissions: string[];
        sensitivePermissions: string[];
        playbackMaxDays: number;
      };
      setFleetUsers((current) => [
        ...current,
        {
          ...created,
          disabled: false,
          createdAt: new Date().toISOString(),
        },
      ]);
      setUserCreateOpen(false);
      setUserStatusTab("active");
      setUserCreateDeviceIds([]);
      setUserCreatePreset("consulta");
      setUserCreatePlaybackMaxDays(0);
      showFeedback(
        "success",
        "Utilizador criado. A conta já está ativa; partilhe a senha inicial por um canal seguro.",
      );
    } catch {
      setUserCreateError("Falha de comunicação ao criar o utilizador.");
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

  async function postAccountLifecycleAction(
    userId: string,
    action: "block" | "unblock" | "delete" | "restore",
    body: Record<string, unknown> = {},
  ): Promise<{
    blockedUntil?: string | null;
    deletedAt?: string;
    reason?: string;
  }> {
    if (!supabase) throw new Error("A sessão Supabase está indisponível.");
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
    if (!token || !baseUrl) {
      throw new Error("A sessão ou a configuração da API está indisponível.");
    }

    const response = await fetch(
      `${baseUrl}/api/access/users/${userId}/${action}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      throw new Error(await apiFailureMessage(response, "Não foi possível alterar a conta"));
    }
    return await response.json() as {
      blockedUntil?: string | null;
      deletedAt?: string;
      reason?: string;
    };
  }

  async function submitAccountLifecycleAction() {
    if (!accountLifecycleDialog) return;
    if (
      accountLifecycleDialog.action === "delete" &&
      accessRoleCode !== "developer"
    ) {
      setAccountLifecycleError("A eliminação de contas é reservada ao Programador.");
      return;
    }

    let durationDays: number | null = null;
    if (accountLifecycleDialog.action === "block" && !blockIndefinite) {
      durationDays = Number(blockDurationDays);
      if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 365) {
        setAccountLifecycleError("Escolha uma duração entre 1 e 365 dias.");
        return;
      }
    }
    if (accountLifecycleDialog.action === "delete" && deletionReason.trim().length < 3) {
      setAccountLifecycleError("Indique um motivo com pelo menos 3 caracteres.");
      return;
    }

    setAccountLifecycleSaving(true);
    setAccountLifecycleError("");
    try {
      const { action, user } = accountLifecycleDialog;
      if (action === "block") {
        const result = await postAccountLifecycleAction(user.id, "block", {
          durationDays,
        });
        setFleetUsers((current) => current.map((item) =>
          item.id === user.id
            ? { ...item, disabled: true, blockedUntil: result.blockedUntil ?? null }
            : item,
        ));
        setUserStatusTab("blocked");
        showFeedback(
          "success",
          durationDays === null
            ? "Conta bloqueada por tempo indeterminado."
            : `Conta bloqueada por ${durationDays} dias.`,
        );
      } else {
        const result = await postAccountLifecycleAction(user.id, "delete", {
          reason: deletionReason.trim(),
        });
        setFleetUsers((current) => current.map((item) =>
          item.id === user.id
            ? {
                ...item,
                disabled: true,
                blockedUntil: null,
                deletedAt: result.deletedAt || new Date().toISOString(),
                deletionReason: result.reason || deletionReason.trim(),
              }
            : item,
        ));
        setUserStatusTab("deleted");
        showFeedback("success", "Conta eliminada logicamente. O email continua reservado.");
      }
      setAccountLifecycleDialog(null);
      setDeletionReason("");
      setBlockDurationDays("7");
      setBlockIndefinite(false);
    } catch (error) {
      setAccountLifecycleError(
        error instanceof Error ? error.message : "Não foi possível alterar a conta.",
      );
    } finally {
      setAccountLifecycleSaving(false);
    }
  }

  async function unblockUser(user: FleetUser) {
    setAccountActionUserId(user.id);
    try {
      await postAccountLifecycleAction(user.id, "unblock");
      setFleetUsers((current) => current.map((item) =>
        item.id === user.id
          ? { ...item, disabled: false, blockedUntil: null }
          : item,
      ));
      setUserStatusTab("active");
      showFeedback("success", "Conta desbloqueada.");
    } catch (error) {
      showFeedback(
        "error",
        error instanceof Error ? error.message : "Não foi possível desbloquear a conta.",
      );
    } finally {
      setAccountActionUserId(null);
    }
  }

  async function restoreUser(user: FleetUser) {
    if (accessRoleCode !== "developer") {
      showFeedback("error", "A restauração é reservada ao Programador.");
      return;
    }
    setAccountActionUserId(user.id);
    try {
      await postAccountLifecycleAction(user.id, "restore");
      setFleetUsers((current) => current.map((item) =>
        item.id === user.id
          ? {
              ...item,
              disabled: false,
              blockedUntil: null,
              deletedAt: null,
              deletionReason: null,
            }
          : item,
      ));
      setUserStatusTab("active");
      showFeedback("success", "Conta restaurada.");
    } catch (error) {
      showFeedback(
        "error",
        error instanceof Error ? error.message : "Não foi possível restaurar a conta.",
      );
    } finally {
      setAccountActionUserId(null);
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
      setEditingUser(null);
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
      const blockReason = getEngineStopBlockReason(position);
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

      const params = new URLSearchParams({
        deviceId: String(trip.deviceId),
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
    const profileTripsVisible = Boolean(
      viewingVehicle &&
      vehicleProfileTab === "trips" &&
      hasAccess("trips.view"),
    );
    if (
      (activeSection === "trips" || profileTripsVisible) &&
      sessionReady &&
      tripFiltersReady &&
      (tripPeriod !== "custom" ||
        (Boolean(customFrom && customTo) && !customRangeNeedsApply))
    ) {
      void loadTrips();
    }
  }, [
    activeSection,
    customFrom,
    customRangeNeedsApply,
    customTo,
    tripPeriod,
    tripFiltersReady,
    selectedDeviceId,
    sessionReady,
    viewingVehicle?.id,
    vehicleProfileTab,
    tripDeviceIdsSignature,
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

        const canUseWeekOverview =
          accessRoleCode === "developer" ||
          (hasAccess("playback.view") && playbackMaxDays >= 7);
        const range = canUseWeekOverview
          ? getMaputoWeekRange()
          : getMaputoDayRange();
        const reports: TripReport[] = [];
        for (let offset = 0; offset < reportDeviceIds.length; offset += 4) {
          const batch = reportDeviceIds.slice(offset, offset + 4);
          const batchReports = await Promise.all(batch.map(async (deviceId) => {
            const params = new URLSearchParams({
              deviceId: String(deviceId),
              from: range.from,
              to: range.to,
            });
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
    playbackMaxDays,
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
      profileAlertsVisible ||
      (activeSection === "overview" &&
        (accessRoleCode === "developer" ||
          effectivePermissions.includes("alerts.view")));
    if (!supabase || !sessionReady || !shouldLoadAlerts) return;

    let active = true;
    const controller = new AbortController();
    const loadAlerts = async () => {
      setAlertsLoading(true);
      setAlertsLoadError("");
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          const message = "A sessão ou a configuração da API está indisponível.";
          setAlertsLoadError(message);
          if (activeSection === "alerts") showFeedback("error", message);
          return;
        }
        const response = await fetch(`${baseUrl}/api/alerts`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (!response.ok) {
          setAlerts([]);
          const message = await apiFailureMessage(response, "Não foi possível carregar os alertas");
          setAlertsLoadError(message);
          if (activeSection === "alerts") showFeedback("error", message);
          return;
        }
        setAlerts((await response.json()) as FleetAlert[]);
      } catch {
        if (active && !controller.signal.aborted) {
          setAlerts([]);
          const message = "Falha de comunicação ao carregar os alertas.";
          setAlertsLoadError(message);
          if (activeSection === "alerts") showFeedback("error", message);
        }
      } finally {
        if (active) setAlertsLoading(false);
      }
    };

    void loadAlerts();
    return () => {
      active = false;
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
    const tripUserFilter = activeSection === "trips" && canManageUsers();
    if (!supabase || !sessionReady ||
        (activeSection !== "users" && !adminOverview && !tripUserFilter)) return;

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

        if (activeSection !== "users") return;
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
    sessionReady,
    supabase,
  ]);

  useEffect(() => {
    if (activeSection !== "users") return;
    const now = Date.now();
    const nextExpiry = fleetUsers
      .filter((user): user is FleetUser & { blockedUntil: string } =>
        user.disabled && !user.deletedAt && typeof user.blockedUntil === "string")
      .map((user) => Date.parse(user.blockedUntil))
      .filter((expiresAt) => Number.isFinite(expiresAt) && expiresAt > now)
      .sort((a, b) => a - b)[0];
    if (nextExpiry === undefined) return;

    const timer = window.setTimeout(
      () => setOrganizationRefreshVersion((version) => version + 1),
      Math.max(0, nextExpiry - now + 250),
    );
    return () => window.clearTimeout(timer);
  }, [activeSection, fleetUsers]);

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
          canManageUsers()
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
    if (activeSection !== "alerts" || alertWorkspaceTab !== "rules") return;
    const editableVehicles = hasAccess("vehicles.edit") ? devices : [];
    const editableGroups = hasAccess("groups.edit") ? vehicleGroups : [];
    let targetType = alertRuleTargetType;
    if (targetType === "vehicle" && !editableVehicles.length && editableGroups.length) {
      targetType = "group";
    } else if (targetType === "group" && !editableGroups.length && editableVehicles.length) {
      targetType = "vehicle";
    }

    const currentTargetExists = targetType === "vehicle"
      ? editableVehicles.some((device) => String(device.id) === alertRuleTargetId)
      : editableGroups.some((group) => group.id === alertRuleTargetId);
    if (currentTargetExists && targetType === alertRuleTargetType) return;

    if (targetType === "vehicle") {
      const target = currentTargetExists
        ? editableVehicles.find((device) => String(device.id) === alertRuleTargetId)
        : editableVehicles[0];
      setAlertRuleTargetType("vehicle");
      setAlertRuleTargetId(target ? String(target.id) : "");
      setAlertRuleValue(
        target?.speedLimitKmh == null ? "" : String(target.speedLimitKmh),
      );
    } else {
      const target = currentTargetExists
        ? editableGroups.find((group) => group.id === alertRuleTargetId)
        : editableGroups[0];
      setAlertRuleTargetType("group");
      setAlertRuleTargetId(target?.id || "");
      setAlertRuleValue(
        target?.speed_limit_kmh == null ? "" : String(target.speed_limit_kmh),
      );
    }
  }, [
    activeSection,
    alertRuleTargetId,
    alertRuleTargetType,
    alertWorkspaceTab,
    accessRoleCode,
    devices,
    effectivePermissions,
    vehicleGroups,
  ]);

  useEffect(() => {
    if (!supabase ||
        !sessionReady ||
        (activeSection !== "map" &&
          activeSection !== "alerts" &&
          !(activeSection === "vehicles" && vehicleTab === "vehicles")) ||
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
      return;
    }

    const loadNotifications = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) return;
        const response = await fetch(`${baseUrl}/api/notifications`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (response.ok) {
          setNotifications((await response.json()) as NotificationEntry[]);
        }
        const channelsResponse = await fetch(`${baseUrl}/api/notifications/channels`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (channelsResponse.ok) {
          setNotificationChannels(await channelsResponse.json());
        }
      } catch {
        setNotifications([]);
      }
    };

    void loadNotifications();
    const interval = window.setInterval(loadNotifications, 15000);
    return () => window.clearInterval(interval);
  }, [
    accessLoaded,
    accessRoleCode,
    effectivePermissions,
    sessionReady,
    supabase,
  ]);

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

  const userOverviewCanViewAudit =
    accessRoleCode === "developer" || effectivePermissions.includes("audit.view");
  useEffect(() => {
    const userId = userOverviewTarget?.id;
    if (!userId) {
      setUserOverviewAuditEntries([]);
      setUserOverviewAuditError("");
      setUserOverviewAuditLoading(false);
      return;
    }
    if (!userOverviewCanViewAudit) {
      setUserOverviewAuditEntries([]);
      setUserOverviewAuditError("");
      setUserOverviewAuditLoading(false);
      return;
    }
    if (!sessionReady) {
      setUserOverviewAuditLoading(true);
      return;
    }
    if (!supabase) {
      setUserOverviewAuditEntries([]);
      setUserOverviewAuditError("A sessão ou a configuração da API está indisponível.");
      setUserOverviewAuditLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    const loadUserAudit = async () => {
      setUserOverviewAuditLoading(true);
      setUserOverviewAuditError("");
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        const token = data.session?.access_token;
        const baseUrl = process.env.NEXT_PUBLIC_FLEET_API_URL;
        if (!token || !baseUrl) {
          throw new Error("A sessão ou a configuração da API está indisponível.");
        }
        const params = new URLSearchParams({ userId, pageSize: "5" });
        const response = await fetch(`${baseUrl}/api/audit?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active) return;
        if (!response.ok) {
          throw new Error(await apiFailureMessage(
            response,
            "Não foi possível carregar as ações recentes.",
          ));
        }
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" ||
            !Array.isArray((result as AuditResponse).entries)) {
          throw new Error("A plataforma devolveu ações recentes num formato inesperado.");
        }
        setUserOverviewAuditEntries((result as AuditResponse).entries);
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setUserOverviewAuditEntries([]);
          setUserOverviewAuditError(
            error instanceof Error
              ? error.message
              : "Falha de comunicação ao carregar as ações recentes.",
          );
        }
      } finally {
        if (active) setUserOverviewAuditLoading(false);
      }
    };
    void loadUserAudit();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    accessRoleCode,
    effectivePermissions,
    sessionReady,
    supabase,
    userOverviewCanViewAudit,
    userOverviewTarget?.id,
  ]);

  const vehicleListSource = showDeletedVehicles && accessRoleCode === "developer"
    ? deletedVehicles
    : devices;
  const searchedDevices = vehicleListSource.filter((device) => {
    const matchesSearch =
      `${device.name} ${accessRoleCode === "developer" ? device.uniqueId || "" : ""} ${device.category || ""} ${device.plate || ""} ${device.brand || ""} ${device.model || ""} ${device.ownerName || ""}`
        .toLowerCase()
        .includes(search.toLowerCase());
    return matchesSearch;
  });

  const vehicleListDevices = searchedDevices.filter((device) => {
    const state = getVehicleDisplayState(positionsByDevice.get(device.id), device.status);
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
  const filteredAlerts = alerts.filter((alert) => {
    const matchesStatus = alertStatusFilter === "all" ||
      alert.status === alertStatusFilter;
    const matchesType =
      alertTypeFilter === "all" ||
      (alertTypeFilter === "overspeed" && /overspeed/i.test(alert.type)) ||
      (alertTypeFilter === "geofence" && /geofence/i.test(alert.type)) ||
      (alertTypeFilter === "harsh" && /harsh/i.test(alert.type)) ||
      (alertTypeFilter === "alarm" && /alarm/i.test(alert.type));
    return matchesStatus && matchesType;
  });
  const alertRuleEditableVehicles = hasAccess("vehicles.edit") ? devices : [];
  const alertRuleEditableGroups = hasAccess("groups.edit") ? vehicleGroups : [];
  const unconfiguredAlertVehicle = alertRuleEditableVehicles.find((device) =>
    device.speedLimitKmh === null || device.speedLimitKmh === undefined,
  );
  const unconfiguredAlertGroup = alertRuleEditableGroups.find((group) =>
    group.speed_limit_kmh === null || group.speed_limit_kmh === undefined,
  );
  const alertRuleCreationTarget = unconfiguredAlertVehicle
    ? { targetType: "vehicle" as const, targetId: String(unconfiguredAlertVehicle.id) }
    : unconfiguredAlertGroup
      ? { targetType: "group" as const, targetId: unconfiguredAlertGroup.id }
      : null;
  const editingVehicleMembershipGroup = editingVehicle
    ? vehicleGroups.find((group) =>
        group.vehicle_group_members?.some((member) =>
          member.traccar_device_id === editingVehicle.id,
        ),
      )
    : undefined;
  const editingVehicleSpeedRule = editingVehicle?.speedLimitKmh != null
    ? `${editingVehicle.speedLimitKmh} km/h · regra do veículo`
    : editingVehicleMembershipGroup?.speed_limit_kmh != null
      ? `${editingVehicleMembershipGroup.speed_limit_kmh} km/h · grupo ${editingVehicleMembershipGroup.name}`
      : null;
  const configuredSpeedLimitRules: Array<{
    id: string;
    targetType: "vehicle" | "group";
    targetId: string;
    label: string;
    limitKmh: number;
    canEdit: boolean;
  }> = [
    ...(hasAccess("vehicles.view")
      ? devices.flatMap((device) =>
          device.speedLimitKmh === null || device.speedLimitKmh === undefined
            ? []
            : [{
                id: `vehicle-${device.id}`,
                targetType: "vehicle" as const,
                targetId: String(device.id),
                label: device.plate || device.name,
                limitKmh: device.speedLimitKmh,
                canEdit: hasAccess("vehicles.edit"),
              }],
        )
      : []),
    ...(hasAccess("groups.view")
      ? vehicleGroups.flatMap((group) =>
          group.speed_limit_kmh === null || group.speed_limit_kmh === undefined
            ? []
            : [{
                id: `group-${group.id}`,
                targetType: "group" as const,
                targetId: group.id,
                label: group.name,
                limitKmh: group.speed_limit_kmh,
                canEdit: hasAccess("groups.edit"),
              }],
        )
      : []),
  ];
  const mapSearchTerm = `${search} ${mapSearch}`.trim().toLowerCase();
  const mapFilteredDevices = devices
    .filter((device) => {
      if (!mapSearchTerm) return true;
      return `${device.name} ${device.plate || ""}`
        .toLowerCase()
        .includes(mapSearchTerm);
    })
    .filter((device) => {
      const state = getVehicleDisplayState(positionsByDevice.get(device.id), device.status);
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
      const leftState = getVehicleDisplayState(positionsByDevice.get(left.id), left.status);
      const rightState = getVehicleDisplayState(positionsByDevice.get(right.id), right.status);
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
  const mapHasActiveFilter = vehicleStateFilter !== "all" ||
    mapGroupFilter !== "all" ||
    Boolean(mapSearchTerm);
  function focusMapVehicle(device: Device) {
    const position = positionsByDevice.get(device.id);
    if (!position || !isValidCoordinates(position.latitude, position.longitude)) {
      showFeedback(
        "info",
        "Este veículo ainda não enviou uma posição GPS; não é possível focá-lo no mapa.",
      );
      return;
    }
    setSelectedDeviceId(device.id);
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
    if (!hasAccess("trips.export") || tripsLoading || visibleTrips.length === 0) return;

    const csv = buildTripReportCsv({
      deviceName: tripReportScopeLabel,
      period: tripReportPeriodLabel,
      trips: visibleTrips,
      devicesById: tripReportDevices,
      selectedTrip: selectedTrip && visibleTrips.includes(selectedTrip)
        ? selectedTrip
        : null,
      stops: tripStops,
    });
    const blob = new Blob([`\uFEFF${csv}`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const vehicleFileName = (tripUserFilter === "all" ? "frota" : "utilizador")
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
    if (!hasAccess("reports.export") || tripsLoading || visibleTrips.length === 0) return;
    window.print();
  }

  const selectedPosition = selectedDevice
    ? positionsByDevice.get(selectedDevice.id)
    : undefined;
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

  const selectedVehicleDisplayState = getVehicleDisplayState(
    selectedPosition,
    selectedDevice?.status,
  );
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
  function renderVehicleQuickDetails(device: Device, compact = false) {
    const position = positionsByDevice.get(device.id);
    const state = getVehicleDisplayState(position, device.status);
    const positionTime = position?.fixTime || device.lastUpdate;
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
        missingTechnicalFields.push("velocidade GPS");
      }

      const telemetryFields = getVehicleTelemetryFields(attributes);
      for (const telemetryField of telemetryFields) {
        technicalFields.push(telemetryField);
      }

      if (!telemetryFields.some((field) => field.label === "Sinal")) {
        missingTechnicalFields.push("sinal");
      }
      if (!telemetryFields.some((field) => field.label === "Ignição")) {
        missingTechnicalFields.push("ignição");
      }
      if (!telemetryFields.some((field) => field.label === "Bateria")) {
        missingTechnicalFields.push("bateria");
      }

      const distanceValue = attributes.totalDistance;
      if (typeof distanceValue === "number" && Number.isFinite(distanceValue)) {
        technicalFields.push({
          label: "Distância total",
          value: `${(distanceValue / 1000).toFixed(2)} km`,
        });
      }

    }

    const warning = state === "offline"
        ? positionTime
          ? `Sem sinal recente. Última posição ${formatRelativeTime(positionTime).toLocaleLowerCase("pt-MZ")}.`
          : "Este veículo nunca enviou uma posição GPS."
        : positionIsStale
          ? `Última posição recebida ${formatRelativeTime(positionTime).toLocaleLowerCase("pt-MZ")}; estado baseado na última leitura GPS.`
        : state === "unknown"
          ? "Não foi possível determinar o estado actual do veículo com os dados disponíveis."
          : null;

    return (
      <VehicleQuickDetails
        name={device.name}
        plate={device.plate}
        state={state}
        stateLabel={getVehicleDisplayStateLabel(state)}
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
      state: getVehicleDisplayState(position, device.status),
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
    ? getVehicleDisplayState(selectedPosition, selectedDevice?.status)
    : "offline";
  const profilePositionTime = selectedPosition?.fixTime || selectedDevice?.lastUpdate || "";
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
  const profilePositionWarning = profileVehicleState === "offline"
      ? profilePositionTime
        ? `Última posição ${formatRelativeTime(profilePositionTime).toLocaleLowerCase("pt-MZ")}; o veículo está sem sinal recente.`
        : "Este veículo nunca enviou uma posição GPS."
      : profilePositionIsStale
        ? `Última posição ${formatRelativeTime(profilePositionTime).toLocaleLowerCase("pt-MZ")}; estado baseado na última leitura GPS.`
      : profileVehicleState === "unknown"
        ? "Não foi possível determinar o estado actual do veículo com os dados disponíveis."
        : undefined;
  const profileGroup = selectedDevice
    ? vehicleGroups.find((group) =>
        group.vehicle_group_members?.some((member) =>
          member.traccar_device_id === selectedDevice.id,
        ),
      )
    : undefined;
  const profileSpeedLimitKmh = selectedDevice?.speedLimitKmh ??
    profileGroup?.speed_limit_kmh ??
    null;
  const profileSpeedLimitSource = selectedDevice?.speedLimitKmh !== null &&
      selectedDevice?.speedLimitKmh !== undefined
    ? "Veículo"
    : profileGroup?.speed_limit_kmh !== null &&
        profileGroup?.speed_limit_kmh !== undefined
      ? `Grupo: ${profileGroup.name}`
      : "Padrão global Traccar";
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
  const activeFleetUserCount = fleetUsers.filter(
    (user) => !user.disabled && !user.deletedAt,
  ).length;
  const blockedFleetUserCount = fleetUsers.filter(
    (user) => user.disabled && !user.deletedAt,
  ).length;
  const deletedFleetUserCount = fleetUsers.filter(
    (user) => Boolean(user.deletedAt),
  ).length;
  const usersForStatus = fleetUsers.filter((user) => {
    if (userStatusTab === "deleted") return Boolean(user.deletedAt);
    if (userStatusTab === "blocked") return user.disabled && !user.deletedAt;
    return !user.disabled && !user.deletedAt;
  });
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
          {canOpenSection("overview") && (
            <button
              className={`nav-item ${activeSection === "overview" ? "active" : ""}`}
              onClick={() => navigateToSection("overview")}
              aria-current={activeSection === "overview" ? "page" : undefined}
            >
              <Home size={18} />Visão geral
            </button>
          )}
          {hasAccess("map.view") && <button
            className={`nav-item ${activeSection === "map" ? "active" : ""}`}
            onClick={() => navigateToSection("map")}
            aria-current={activeSection === "map" ? "page" : undefined}
          >
            <MapPinned size={18} />Mapa
          </button>}
          {hasAccess("vehicles.view") && <button
            className={`nav-item ${activeSection === "vehicles" ? "active" : ""}`}
            onClick={() => navigateToSection("vehicles")}
            aria-current={activeSection === "vehicles" ? "page" : undefined}
          >
            <Navigation size={18} />Veículos
          </button>}
          {hasAccess("trips.view") && <button
            className={`nav-item ${activeSection === "trips" ? "active" : ""}`}
            onClick={() => navigateToSection("trips")}
            aria-current={activeSection === "trips" ? "page" : undefined}
          >
            <Activity size={18} />Viagens
          </button>}
          {hasAccess("alerts.view") && <button
            className={`nav-item ${activeSection === "alerts" ? "active" : ""}`}
            onClick={() => navigateToSection("alerts")}
            aria-current={activeSection === "alerts" ? "page" : undefined}
          >
            <CircleGauge size={18} />Alertas
          </button>}
          {canManageUsers() && <button
            className={`nav-item ${activeSection === "users" ? "active" : ""}`}
            onClick={() => navigateToSection("users")}
            aria-current={activeSection === "users" ? "page" : undefined}
          >
            <Users size={18} />Utilizadores
          </button>}
          {hasAccess("geofences.view") && <button
            className={`nav-item ${activeSection === "geofences" ? "active" : ""}`}
            aria-current={activeSection === "geofences" ? "page" : undefined}
            onClick={() => {
              setGeofenceMapCenter([latitude, longitude]);
              navigateToSection("geofences");
            }}
          >
            <MapPinned size={18} />Geocercas
          </button>}
          {hasAccess("audit.view") && (
            <button
              className={`nav-item ${activeSection === "audit" ? "active" : ""}`}
              onClick={() => navigateToSection("audit")}
              aria-current={activeSection === "audit" ? "page" : undefined}
            >
              <ShieldCheck size={18} />Auditoria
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
          <label className="search-box">
            <Search size={17} aria-hidden="true" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || activeSection === "map" || activeSection === "vehicles") {
                  return;
                }
                if (hasAccess("vehicles.view")) navigateToSection("vehicles");
                else if (hasAccess("map.view")) navigateToSection("map");
              }}
              aria-label="Pesquisar veículos"
              placeholder="Pesquisar veículos por nome ou matrícula"
            />
          </label>
          <div className="notification-wrap" ref={notificationWrapRef}>
            <button
              className="icon-button notification-button"
              onClick={() => setNotificationOpen((value) => !value)}
              aria-label="Abrir notificações"
            >
              <Bell size={18} />
              {notifications.filter((notification) => notification.status === "unread").length > 0 && (
                <span />
              )}
            </button>
            {notificationOpen && (
              <div className="notification-panel">
                <div className="notification-heading">
                  <strong>Notificações</strong>
                  <button type="button" onClick={() => void enableBrowserNotifications()}>
                    Ativar no navegador
                  </button>
                </div>
                <div className="notification-channels">
                  <span>Email: {notificationChannels.email ? "Ativo" : "Não configurado"}</span>
                  <span>WhatsApp: {notificationChannels.whatsapp ? "Ativo" : "Não configurado"}</span>
                  <InfoTip label="Sobre os canais de notificação">
                    Email e WhatsApp dependem de webhooks configurados no backend. “Ativo” indica configuração disponível, não confirmação de entrega. Notificações do navegador exigem permissão neste dispositivo.
                  </InfoTip>
                </div>
                {notifications.length === 0 ? (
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
          <div className="profile-wrap" ref={profileWrapRef}>
            <button
              type="button"
              className="profile-button"
              aria-expanded={profileMenuOpen}
              aria-haspopup="menu"
              onClick={() => setProfileMenuOpen((open) => !open)}
            >
              <div className="avatar" aria-hidden="true">{getInitials(profileName)}</div>
              <div>
                <strong>{profileName}</strong>
                <span>{profileRole}</span>
              </div>
            </button>
            {profileMenuOpen && (
              <div className="profile-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setProfileNameInput(profileName);
                    void supabase?.auth.getUser().then(({ data }) => {
                      const user = data.user;
                      setProfileEmailInput(user?.email || "");
                      setProfileContactInput(String(user?.user_metadata?.contact || ""));
                      setProfileWhatsAppInput(String(user?.user_metadata?.whatsapp || ""));
                    });
                    setProfileDrawerOpen(true);
                  }}
                >
                  Editar perfil
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setAccountDrawerOpen(true);
                  }}
                >
                  Gerir conta
                </button>
              </div>
            )}
          </div>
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
            eyebrow={activeSection === "overview" ? "" : "CENTRO DE OPERAÇÕES"}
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
            ) : activeSection === "vehicles" && hasAccess("vehicles.create") ? (
              <button
                type="button"
                className="primary-button"
                onClick={openVehicleCreateDrawer}
              >
                Novo veículo
              </button>
            ) : activeSection === "users" && canManageUsers() ? (
              <button
                type="button"
                className="primary-button"
                onClick={usersActiveTab === "organizations"
                  ? () => setOrganizationCreateOpen(true)
                  : openUserCreateDrawer}
              >
                {usersActiveTab === "organizations" ? "Nova organização" : "Novo utilizador"}
              </button>
            ) : undefined}
          />

          {actionFeedback && (
            <div
              ref={actionFeedbackRef}
              className={`action-feedback ${actionFeedback.kind}`}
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
                tone="green"
                label="Em movimento"
                value={devices.filter((device) =>
                  getVehicleDisplayState(positionsByDevice.get(device.id), device.status) === "moving",
                ).length}
              />
              <KpiCard
                icon={<CircleGauge size={18} />}
                tone="parked"
                label="Parados"
                value={devices.filter((device) =>
                  getVehicleDisplayState(positionsByDevice.get(device.id), device.status) === "parked",
                ).length}
              />
              <KpiCard
                icon={<Clock3 size={18} />}
                tone="amber"
                label="Ociosos"
                value={devices.filter((device) =>
                  getVehicleDisplayState(positionsByDevice.get(device.id), device.status) === "idle",
                ).length}
              />
              <KpiCard
                icon={<ShieldCheck size={18} />}
                tone="red"
                label="Offline / sem estado fiável"
                value={devices.filter((device) => {
                    const state = getVehicleDisplayState(
                      positionsByDevice.get(device.id),
                      device.status,
                    );
                    return state === "offline" || state === "stale" || state === "unknown";
                  }).length}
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
                  <button
                    type="button"
                    className="vehicle-incomplete-link"
                    onClick={() => {
                      setVehicleIncompleteOnly(true);
                      setShowDeletedVehicles(false);
                      setVehicleTab("vehicles");
                      setVehicleListStateFilter("all");
                      navigateToSection("vehicles", { filtro: "incomplete" });
                    }}
                  >
                    Ver veículos a completar
                  </button>
                )}
              />
            </div>
          ) : activeSection === "trips" ? (
            <div className="metrics">
              <KpiCard
                icon={<Activity size={18} />}
                label="Viagens"
                value={tripsLoading ? "Carregando" : visibleTrips.length}
              />
              <KpiCard
                icon={<Navigation size={18} />}
                tone="green"
                label="Distância"
                value={`${tripSummary.distanceKm.toFixed(2)} km`}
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
                    <InfoTip label="Sobre a velocidade máxima">
                      Valor máximo informado pelo Traccar nas viagens válidas, convertido de nós para km/h.
                    </InfoTip>
                  </>
                )}
                value={tripSummary.maxSpeedKmh === null
                  ? "—"
                  : `${tripSummary.maxSpeedKmh.toFixed(1)} km/h`}
              />
            </div>
          ) : activeSection === "alerts" ? (
            <div className="metrics">
              <KpiCard icon={<CircleGauge size={18} />} label="Alertas abertos" value={alertsLoading ? "Carregando" : alerts.filter((alert) => alert.status === "open").length} />
              <KpiCard
                icon={<CircleGauge size={18} />}
                tone="amber"
                label="Excesso de velocidade"
                value={alertsLoading
                  ? "Carregando"
                  : alerts.filter((alert) =>
                      alert.status === "open" && /overspeed/i.test(alert.type),
                    ).length}
                note={(
                  <button
                    type="button"
                    className="vehicle-incomplete-link"
                    onClick={() => {
                      setAlertStatusFilter("open");
                      setAlertTypeFilter("overspeed");
                      navigateToSection("alerts", { tipo: "overspeed" });
                    }}
                  >
                    Ver excesso de velocidade
                  </button>
                )}
              />
              <KpiCard icon={<ShieldCheck size={18} />} tone="green" label="Reconhecidos" value={alertsLoading ? "Carregando" : alerts.filter((alert) => alert.status === "acknowledged").length} />
              <KpiCard icon={<ShieldCheck size={18} />} tone="navy" label="Resolvidos" value={alertsLoading ? "Carregando" : alerts.filter((alert) => alert.status === "resolved").length} />
            </div>
          ) : activeSection === "users" ? (
            <div className="metrics">
              <KpiCard icon={<Users size={18} />} label="Utilizadores ativos" value={usersLoading ? "Carregando" : usersLoadError ? "Indisponível" : fleetUsers.filter((user) => !user.disabled).length} />
              <KpiCard icon={<ShieldCheck size={18} />} tone="green" label="Utilizadores bloqueados" value={usersLoading ? "Carregando" : usersLoadError ? "Indisponível" : fleetUsers.filter((user) => user.disabled).length} />
              <KpiCard icon={<Navigation size={18} />} tone="amber" label="Veículos atribuídos" value={usersLoading ? "Carregando" : usersLoadError ? "Indisponível" : fleetUsers.length ? new Set(fleetUsers.flatMap((user) => user.deviceIds)).size : (accessLoaded ? accessDeviceIds.length : "Carregando")} />
            </div>
          ) : activeSection === "geofences" ? (
            <div className="metrics">
              <KpiCard icon={<MapPinned size={18} />} label="Geocercas" value={geofencesLoading ? "Carregando" : geofences.length} />
              <KpiCard icon={<ShieldCheck size={18} />} tone="green" label="Veículos permitidos" value={devices.length} />
              <KpiCard icon={<CircleGauge size={18} />} tone="amber" label="Com alertas" value={alerts.filter((alert) => /geofence/i.test(alert.type)).length} />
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
                  <div>
                    <strong>{dataWarning ? "—" : overviewFleetCounts.moving}</strong>
                    <span>Em movimento</span>
                  </div>
                  <div>
                    <strong>{dataWarning ? "—" : overviewFleetCounts.parked + overviewFleetCounts.idle}</strong>
                    <span>Parados</span>
                  </div>
                  <div>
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
                      icon={<Activity size={20} />}
                      label="Em movimento"
                      value={dataWarning ? "—" : overviewFleetCounts.moving}
                      note={
                        <>
                          {dataWarning
                            ? "Dados indisponíveis"
                            : overviewFleetCounts.total
                              ? `${Math.round(overviewFleetCounts.moving / overviewFleetCounts.total * 100)}% do âmbito`
                              : "Sem veículos visíveis"}
                          {overviewFleetCounts.moving > 0 && hasAccess("vehicles.view") && (
                            <button
                              type="button"
                              className="overview-link"
                              onClick={() => {
                                setVehicleListStateFilter("moving");
                                setVehicleIncompleteOnly(false);
                                setShowDeletedVehicles(false);
                                setVehicleTab("vehicles");
                                navigateToSection("vehicles", { filtro: "moving" });
                              }}
                            >
                              Ver em movimento
                            </button>
                          )}
                        </>
                      }
                    />
                  )}
                  {hasAccess("trips.view") && (
                    <KpiCard
                      variant="overview"
                      icon={<Route size={20} />}
                      label="Distância percorrida · 7 dias"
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
                            : overviewScopeLabel}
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
                            <p className="eyebrow">ESTADO ATUAL</p>
                            <h3>Estado da frota</h3>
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
                                  className="overview-status-dot"
                                  style={{ backgroundColor: segment.color }}
                                  aria-hidden="true"
                                />
                                <button
                                  type="button"
                                  className="overview-status-link"
                                  onClick={() => {
                                    if (!hasAccess("vehicles.view")) return;
                                    const filtro =
                                      segment.label === "Em movimento"
                                        ? "moving"
                                        : segment.label === "Parado"
                                          ? "parked"
                                          : segment.label === "Ocioso"
                                            ? "idle"
                                            : "offline";
                                    setVehicleListStateFilter(
                                      filtro as "moving" | "parked" | "idle" | "offline",
                                    );
                                    setVehicleIncompleteOnly(false);
                                    setShowDeletedVehicles(false);
                                    setVehicleTab("vehicles");
                                    navigateToSection("vehicles", { filtro });
                                  }}
                                >
                                  {segment.label}
                                </button>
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
                              <p className="eyebrow">ÚLTIMOS 7 DIAS · PT-MZ</p>
                              <h3>Viagens recentes</h3>
                              <small className="overview-panel-caption">{overviewScopeLabel}</small>
                            </div>
                            <button
                              type="button"
                              className="overview-link"
                              onClick={() => {
                                if (hasAccess("playback.view") &&
                                  (unlimitedTripHistory || playbackMaxDays >= 7)) {
                                  selectTripPeriod("week");
                                  navigateToSection("trips", { periodo: "week" });
                                } else {
                                  navigateToSection("trips");
                                }
                              }}
                            >
                              Ver viagens <ArrowRight size={14} aria-hidden="true" />
                            </button>
                          </header>
                          {overviewTripsLoading ? (
                            <p className="overview-state-message" role="status">A carregar viagens dos últimos 7 dias…</p>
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
                          <span><Route size={17} aria-hidden="true" />Sem viagens nos últimos 7 dias em {overviewScopeLabel.toLowerCase()}.</span>
                          <button
                            type="button"
                            className="overview-link"
                            onClick={() => {
                              if (hasAccess("playback.view") &&
                                (unlimitedTripHistory || playbackMaxDays >= 7)) {
                                selectTripPeriod("week");
                                navigateToSection("trips", { periodo: "week" });
                              } else {
                                navigateToSection("trips");
                              }
                            }}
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
                    <small className="overview-section-scope">{overviewScopeLabel}</small>
                    <button
                      type="button"
                      className="overview-link"
                      onClick={() => {
                        setVehicleListStateFilter("offline");
                        setVehicleIncompleteOnly(false);
                        setShowDeletedVehicles(false);
                        setVehicleTab("vehicles");
                        navigateToSection("vehicles", { filtro: "offline" });
                      }}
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
                    <small className="overview-section-scope">{overviewScopeLabel}</small>
                    <button
                      type="button"
                      className="overview-link"
                      onClick={() => navigateToSection("alerts")}
                    >
                      Ver alertas <ArrowRight size={14} aria-hidden="true" />
                    </button>
                    {hasAccess("alerts.view") && (
                      <button
                        type="button"
                        className="overview-link"
                        onClick={() => {
                          setAlertStatusFilter("open");
                          setAlertTypeFilter("geofence");
                          navigateToSection("alerts", { tipo: "geofence" });
                        }}
                      >
                        Alertas de geocerca <ArrowRight size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {alertsLoadError && (
                    <p className="overview-state-message error" role="alert">{alertsLoadError}</p>
                  )}
                  <div className="overview-alert-grid">
                    <article className="overview-alert-card critical">
                      <span><Gauge size={18} aria-hidden="true" /></span>
                      <div><strong>Excesso de velocidade</strong><small>Abertos</small></div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.overspeed}</b>
                    </article>
                    <article className="overview-alert-card attention">
                      <span><Power size={18} aria-hidden="true" /></span>
                      <div><strong>Ignição (On/Off)</strong><small>Abertos</small></div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.ignition}</b>
                    </article>
                    <article className="overview-alert-card critical">
                      <span><BatteryWarning size={18} aria-hidden="true" /></span>
                      <div><strong>Bateria / desconexão</strong><small>Abertos</small></div>
                      <b>{alertsLoading ? "…" : alertsLoadError ? "—" : overviewAlertCounts.batteryOrOffline}</b>
                    </article>
                    <article className="overview-alert-card attention">
                      <span><MapPinned size={18} aria-hidden="true" /></span>
                      <div><strong>Geocercas</strong><small>Abertos</small></div>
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
                      {canManageUsers() && (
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
                              onClick={() => navigateToSection("audit", { filtro: "audit" })}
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
                  {(vehicleListStateFilter !== "all" || vehicleIncompleteOnly) && (
                    <button
                      type="button"
                      className="mini-link-filter-chip"
                      aria-label="Remover filtro de veículos"
                      onClick={() => {
                        setVehicleListStateFilter("all");
                        setVehicleIncompleteOnly(false);
                        setSearch("");
                        const url = new URL(window.location.href);
                        url.searchParams.delete("filtro");
                        window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
                      }}
                    >
                      Filtro:
                      {" "}
                      {vehicleIncompleteOnly
                        ? "Cadastro incompleto"
                        : vehicleListStateFilter === "offline"
                          ? "Offline / sem dados actuais"
                          : vehicleListStateFilter === "moving"
                            ? "Em movimento"
                            : vehicleListStateFilter === "parked"
                              ? "Parado"
                              : "Ocioso"}
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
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
                    <select
                      value={vehicleListStateFilter}
                      onChange={(event) =>
                        setVehicleListStateFilter(
                          event.target.value as typeof vehicleListStateFilter,
                        )
                      }
                      aria-label="Filtrar veículos por estado"
                    >
                      <option value="all">Todos os estados</option>
                      <option value="moving">Em movimento</option>
                      <option value="parked">Parado</option>
                      <option value="idle">Ocioso</option>
                      <option value="offline">Offline / sem dados actuais</option>
                    </select>
                  )}
                  {vehicleIncompleteOnly && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setVehicleIncompleteOnly(false)}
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
                  title={vehicleListSource.length ? "Sem resultados" : "Sem veículos"}
                  description={showDeletedVehicles
                    ? "Não existem veículos eliminados para apresentar."
                    : vehicleListSource.length
                      ? "Nenhum veículo corresponde à pesquisa ou aos filtros."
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
                    const state = getVehicleDisplayState(position, device.status);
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
                        <select name="groupOrganization" required defaultValue="">
                          <option value="" disabled>Escolha uma organização</option>
                          {organizations
                            .filter((organization) => !organization.archived_at)
                            .map((organization) => (
                            <option key={organization.id} value={organization.id}>
                              {organization.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Nome
                        <input name="groupName" required minLength={2} maxLength={100} />
                      </label>
                      <label className="group-description-field">
                        Descrição
                        <input name="groupDescription" maxLength={500} />
                      </label>
                      <fieldset className="group-vehicle-picker">
                        <legend>Veículos</legend>
                        {devices.length === 0 ? (
                          <p className="section-note">Sem veículos disponíveis.</p>
                        ) : (
                          devices.map((device) => (
                            <label key={device.id}>
                              <input
                                type="checkbox"
                                name="groupDeviceIds"
                                value={device.id}
                              />
                              <span>{device.plate || device.name}</span>
                            </label>
                          ))
                        )}
                      </fieldset>
                      {organizationsLoadError && (
                        <p className="form-error">{organizationsLoadError}</p>
                      )}
                      <div className="vehicle-form-actions">
                        <button
                          type="submit"
                          className="primary-button"
                          disabled={!organizations.length}
                        >
                          Criar grupo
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
                      {editingVehicleGroup && (
                        <form className="vehicle-form group-edit-form" onSubmit={saveVehicleGroup}>
                          <h3>Editar grupo</h3>
                          <label>
                            Nome
                            <input
                              name="editGroupName"
                              required
                              minLength={2}
                              maxLength={100}
                              defaultValue={editingVehicleGroup.name}
                            />
                          </label>
                          <label>
                            Descrição
                            <input
                              name="editGroupDescription"
                              maxLength={500}
                              defaultValue={editingVehicleGroup.description || ""}
                            />
                          </label>
                          <fieldset className="group-vehicle-picker">
                            <legend>Veículos</legend>
                            {devices.map((device) => (
                              <label key={device.id}>
                                <input
                                  type="checkbox"
                                  checked={vehicleGroupDeviceIds.includes(device.id)}
                                  onChange={() => setVehicleGroupDeviceIds((current) =>
                                    current.includes(device.id)
                                      ? current.filter((id) => id !== device.id)
                                      : [...current, device.id],
                                  )}
                                />
                                <span>{device.plate || device.name}</span>
                              </label>
                            ))}
                          </fieldset>
                          <div className="vehicle-form-actions">
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => {
                                setEditingVehicleGroup(null);
                                setVehicleGroupDeviceIds([]);
                              }}
                            >
                              Cancelar
                            </button>
                            <button type="submit" className="primary-button">
                              Guardar
                            </button>
                          </div>
                        </form>
                      )}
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
                      ) : vehicleGroups.map((group) => (
                        <article key={group.id}>
                          <div>
                            <strong>{group.name}</strong>
                            <span>{group.description || "Sem descrição"}</span>
                          </div>
                          <span>
                            {group.vehicle_group_members?.length || 0} veículo(s)
                          </span>
                          {hasAccess("groups.edit") && (
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => {
                                setEditingVehicleGroup(group);
                                setVehicleGroupDeviceIds(
                                  group.vehicle_group_members?.map((member) =>
                                    member.traccar_device_id,
                                  ) || [],
                                );
                              }}
                            >
                              Editar
                            </button>
                          )}
                        </article>
                      ))}
                    </section>
                  )}
                </div>
              )}
            </div>
          ) : activeSection === "trips" ? (
            <div className="trips-layout">
              <aside className="trips-filters">
                {tripPeriod === "week" &&
                  new URLSearchParams(window.location.search).get("periodo") === "week" && (
                    <button
                      type="button"
                      className="mini-link-filter-chip"
                      aria-label="Remover período dos últimos 7 dias"
                      onClick={() => {
                        selectTripPeriod("today");
                        const url = new URL(window.location.href);
                        url.searchParams.delete("periodo");
                        window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
                      }}
                    >
                      Período: últimos 7 dias
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                <div className="period-tabs">
                  <button
                    className={tripPeriod === "today" ? "active" : ""}
                    onClick={() => selectTripPeriod("today")}
                  >
                    Hoje
                  </button>
                  {hasAccess("playback.view") &&
                    (unlimitedTripHistory || playbackMaxDays >= 7) && (
                    <button
                      className={tripPeriod === "week" ? "active" : ""}
                      onClick={() => selectTripPeriod("week")}
                    >
                      7 dias
                    </button>
                  )}
                  {hasAccess("playback.view") &&
                    (unlimitedTripHistory ||
                      playbackMaxDays >= tripMonthPlaybackDays) && (
                    <button
                      className={tripPeriod === "month" ? "active" : ""}
                      onClick={() => selectTripPeriod("month")}
                    >
                      Mês
                    </button>
                  )}
                  {hasAccess("playback.view") &&
                    (unlimitedTripHistory || playbackMaxDays > 0) && (
                    <button
                      className={tripPeriod === "custom" ? "active" : ""}
                      onClick={() => selectTripPeriod("custom")}
                    >
                      Personalizado
                    </button>
                  )}
                </div>

                {tripPeriod === "custom" && (
                  <div className="custom-period">
                    <label>
                      De
                      <input
                        type="date"
                        min={playbackMinDate || undefined}
                        max={todayDate}
                        value={customFrom}
                        onChange={(event) => {
                          setCustomFrom(event.target.value);
                          setCustomRangeNeedsApply(true);
                        }}
                      />
                    </label>
                    <label>
                      Até
                      <input
                        type="date"
                        min={playbackMinDate || undefined}
                        max={todayDate}
                        value={customTo}
                        onChange={(event) => {
                          setCustomTo(event.target.value);
                          setCustomRangeNeedsApply(true);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="apply-period"
                      onClick={() => setCustomRangeNeedsApply(false)}
                    >
                      Aplicar período
                    </button>
                  </div>
                )}

                <div className="trip-filter-controls">
                  <label className="trip-filter-field">
                    Pesquisar veículo
                    <span className="trip-filter-search">
                      <Search size={15} aria-hidden="true" />
                      <input
                        type="search"
                        aria-label="Pesquisar viagens por veículo ou matrícula"
                        placeholder="Nome ou matrícula"
                        value={tripSearch}
                        onChange={(event) => setTripSearch(event.target.value)}
                      />
                    </span>
                  </label>
                  {canFilterTripsByUser && (
                    <label className="trip-filter-field">
                      Utilizador
                      <select
                        aria-label="Filtrar viagens por utilizador"
                        value={tripUserFilter}
                        disabled={usersLoading || Boolean(usersLoadError)}
                        onChange={(event) => setTripUserFilter(event.target.value)}
                      >
                        <option value="all">Todos os utilizadores</option>
                        {tripUserOptions.map((user) => (
                          <option key={user.id} value={user.id}>
                            {user.displayName || user.email || "Utilizador"}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {canFilterTripsByUser && usersLoadError && (
                    <p className="trip-filter-error" role="status">
                      Não foi possível carregar o filtro por utilizador.
                    </p>
                  )}
                  <p className="trip-filter-count" role="status">
                    {visibleTrips.length} viagem(ns) ·{" "}
                    {new Set(visibleTrips.map((trip) => trip.deviceId)).size} veículo(s)
                  </p>
                </div>

                <div className="trip-list">
                  {(hasAccess("trips.export") || hasAccess("reports.export")) && (
                    <div className="trip-export-actions" aria-label="Exportar relatório">
                      {hasAccess("trips.export") && (
                        <button
                          type="button"
                          title="Descarregar relatório CSV"
                          disabled={tripsLoading || visibleTrips.length === 0}
                          onClick={downloadTripReportCsv}
                        >
                          <Download size={14} aria-hidden="true" />
                          CSV
                        </button>
                      )}
                      {hasAccess("reports.export") && (
                        <button
                          type="button"
                          title="Imprimir ou guardar como PDF"
                          disabled={tripsLoading || visibleTrips.length === 0}
                          onClick={printTripReport}
                        >
                          <Printer size={14} aria-hidden="true" />
                          PDF
                        </button>
                      )}
                    </div>
                  )}
                  {tripsLoading && <p className="trip-empty">Carregando viagens…</p>}
                  {!tripsLoading && tripsLoadError && (
                    <p className="trip-data-warning" role="alert">{tripsLoadError}</p>
                  )}
                  {!tripsLoading && !tripsLoadError &&
                    trips.length === 0 && (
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
                  {!tripsLoading && !tripsLoadError && trips.length > 0 &&
                    visibleTrips.length === 0 && (
                    <EmptyState
                      className="trip-empty-state"
                      compact
                      icon={<Search size={24} />}
                      title="Nenhuma viagem corresponde aos filtros"
                      description="Altere a pesquisa ou o utilizador selecionado."
                      action={(
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => {
                            setTripSearch("");
                            setTripUserFilter("all");
                          }}
                        >
                          Limpar filtros
                        </button>
                      )}
                    />
                  )}
                  {!tripsLoading && !tripsLoadError && tripSummary.invalidCount > 0 && (
                    <p className="trip-data-warning" role="status">
                      {tripSummary.invalidCount} viagem(ns) com dados inconsistentes foram excluídas dos totais.
                    </p>
                  )}
                  {!tripsLoading &&
                    visibleTrips.map((trip, index) => {
                      const vehicle = tripReportDevices.get(trip.deviceId);
                      const vehicleLabel = vehicle?.name || `Veículo ${trip.deviceId}`;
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
                            <strong>{timeLabel} · {vehicleLabel}</strong>
                            <span>Dados inválidos</span>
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
                          <strong>{timeLabel} · {vehicleLabel}</strong>
                          <span>{((trip.distanceMeters ?? 0) / 1000).toFixed(2)} km</span>
                          <small>
                            {vehicle?.plate ? `Matrícula ${vehicle.plate} · ` : ""}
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
                      <span>Veículo</span>
                      <strong>
                        {tripReportDevices.get(selectedTrip.deviceId)?.name ||
                          `Veículo ${selectedTrip.deviceId}`}
                      </strong>
                    </div>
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
                  latitude={selectedTrip && tripPlaybackPoint
                    ? tripPlaybackPoint.latitude
                    : latitude}
                  longitude={selectedTrip && tripPlaybackPoint
                    ? tripPlaybackPoint.longitude
                    : longitude}
                  name={selectedTrip
                    ? tripReportDevices.get(selectedTrip.deviceId)?.name ||
                      `Veículo ${selectedTrip.deviceId}`
                    : "Viagem"}
                  route={tripRouteCoordinates}
                  fitRoute={Boolean(selectedTrip)}
                  followPosition={!selectedTrip}
                  course={selectedTrip ? tripPlaybackPoint?.course : selectedPosition?.course}
                  state={selectedTrip
                    ? tripPlaybackPoint?.speed !== undefined && tripPlaybackPoint.speed > 0.5
                      ? "moving"
                      : "parked"
                    : getVehicleDisplayState(selectedPosition, selectedDevice?.status)}
                  showVehicleMarker={Boolean(selectedTrip && tripPlaybackPoint)}
                />
              </section>
              {hasAccess("reports.export") && !tripsLoading && visibleTrips.length > 0 && (
                <section className="trip-print-report">
                  <header>
                    <div>
                      <p>FLEET TRACKING</p>
                      <h1>Relatório de viagens</h1>
                    </div>
                    <small>Gerado em {new Date().toLocaleString("pt-MZ")}</small>
                  </header>
                  <p>
                    <strong>Âmbito:</strong> {tripReportScopeLabel}
                  </p>
                  <p><strong>Período:</strong> {tripReportPeriodLabel}</p>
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
                  <h2>Viagens do período</h2>
                  <ResponsiveTable label="Relatório de viagens">
                    <table>
                      <thead>
                        <tr>
                          <th>Início</th>
                          <th>Fim</th>
                          <th>Duração</th>
                          <th>Distância</th>
                          <th>Média</th>
                          <th>Máxima</th>
                          <th>Veículo</th>
                          <th>Matrícula</th>
                          <th>Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleTrips.map((trip, index) => {
                          const vehicle = tripReportDevices.get(trip.deviceId);
                          return (
                          <tr key={`${trip.deviceId}-${trip.startTime}-${index}`}>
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
                            <td>{vehicle?.name || `Veículo ${trip.deviceId}`}</td>
                            <td>{vehicle?.plate || "—"}</td>
                            <td>{trip.valid ? "Válida" : `Inválida: ${trip.issue || "dados inconsistentes"}`}</td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </ResponsiveTable>
                  {selectedTrip && (
                    <>
                      <h2>Paragens da viagem de {formatReportDateTime(selectedTrip.startTime)}</h2>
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
                </section>
              )}
            </div>
          ) : activeSection === "alerts" ? (
            <div className="alert-layout">
              <div className="alert-workspace-tabs" role="tablist" aria-label="Gestão de alertas">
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
                  Regras configuradas
                </button>
              </div>
              {alertWorkspaceTab === "events" ? (
                <>
              {(alertTypeFilter !== "all" || alertStatusFilter !== "all") && (
                <div className="mini-link-filter-chip" role="status">
                  Filtro ativo:
                  {alertStatusFilter !== "all" && (
                    <span>
                      {alertStatusFilter === "open"
                        ? " Abertos"
                        : alertStatusFilter === "acknowledged"
                          ? " Reconhecidos"
                          : " Resolvidos"}
                    </span>
                  )}
                  {alertTypeFilter !== "all" && (
                    <span>
                      {alertTypeFilter === "overspeed"
                        ? " Excesso de velocidade"
                        : alertTypeFilter === "geofence"
                          ? " Geocercas"
                          : alertTypeFilter === "harsh"
                            ? " Má condução"
                            : " Alarmes"}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label="Remover filtro de alertas"
                    onClick={() => {
                      setAlertTypeFilter("all");
                      setAlertStatusFilter("all");
                      const url = new URL(window.location.href);
                      url.searchParams.delete("tipo");
                      window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
                    }}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
              <div className="alert-filter-toolbar">
                <select
                  value={alertTypeFilter}
                  onChange={(event) =>
                    setAlertTypeFilter(
                      event.target.value as typeof alertTypeFilter,
                    )
                  }
                  aria-label="Filtrar alertas por tipo"
                >
                  <option value="all">Todos os tipos</option>
                  <option value="overspeed">Excesso de velocidade</option>
                  <option value="geofence">Geocercas</option>
                  <option value="harsh">Má condução</option>
                  <option value="alarm">Alarmes</option>
                </select>
                <select
                  value={alertStatusFilter}
                  onChange={(event) =>
                    setAlertStatusFilter(
                      event.target.value as typeof alertStatusFilter,
                    )
                  }
                  aria-label="Filtrar alertas por estado"
                >
                  <option value="all">Todos os estados</option>
                  <option value="open">Abertos</option>
                  <option value="acknowledged">Reconhecidos</option>
                  <option value="resolved">Resolvidos</option>
                </select>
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
              ) : filteredAlerts.length === 0 ? (
                <EmptyState
                  icon={<CircleGauge size={28} />}
                  title="Sem resultados"
                  description={
                    alertTypeFilter === "all" && alertStatusFilter === "all"
                      ? "Não existem eventos registados para os veículos permitidos."
                      : "Nenhum alerta corresponde aos filtros activos."
                  }
                  action={(
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        if (alertTypeFilter !== "all" || alertStatusFilter !== "all") {
                          setAlertTypeFilter("all");
                          setAlertStatusFilter("all");
                          const url = new URL(window.location.href);
                          url.searchParams.delete("tipo");
                          window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
                        } else {
                          setAlertsRefreshVersion((version) => version + 1);
                        }
                      }}
                    >
                      {alertTypeFilter !== "all" || alertStatusFilter !== "all"
                        ? "Limpar filtros"
                        : "Actualizar alertas"}
                    </button>
                  )}
                />
              ) : (
                <div className="alert-list">
                  {filteredAlerts.map((alert) => {
                    const device = devices.find((item) => item.id === alert.device_id);
                    return (
                      <article className="alert-card" key={alert.event_id}>
                        <div className="alert-main">
                          <strong>{alert.type}</strong>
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
                        {hasAccess("alerts.acknowledge") && (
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
                </>
              ) : (
                <div className="alert-rules-layout">
                  <section className="alert-rule-config-card">
                    <div className="alert-rule-heading">
                      <div>
                        <p className="eyebrow">CONFIGURAÇÃO</p>
                        <h2>Excesso de velocidade</h2>
                      </div>
                      <CircleGauge size={20} aria-hidden="true" />
                    </div>
                    <p className="section-note">
                      Define o limite em km/h por veículo ou grupo. O limite do veículo prevalece sobre o do grupo. Sem limite configurado, é usado o padrão global do Traccar.
                    </p>
                    <p className="section-note">
                      Eventos de curvas bruscas ou má condução dependem do protocolo e dos dados enviados pelo rastreador; ainda não estão configurados aqui.
                    </p>
                    {alertRuleCreationTarget && !alertRuleFormOpen ? (
                      <button
                        type="button"
                        className="primary-button alert-rule-create-button"
                        onClick={() => {
                          setAlertRuleTargetType(alertRuleCreationTarget.targetType);
                          setAlertRuleTargetId(alertRuleCreationTarget.targetId);
                          setAlertRuleValue("");
                          setAlertRuleFormOpen(true);
                        }}
                      >
                        Criar alerta
                      </button>
                    ) : alertRuleFormOpen && (
                      alertRuleEditableVehicles.length > 0 ||
                      alertRuleEditableGroups.length > 0
                    ) ? (
                      <form
                        className="alert-rule-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveSpeedLimitRule();
                        }}
                      >
                        <label>
                          Tipo de alerta
                          <select value="overspeed" disabled aria-label="Tipo de alerta">
                            <option value="overspeed">Excesso de velocidade</option>
                          </select>
                        </label>
                        {(alertRuleEditableVehicles.length > 0 &&
                          alertRuleEditableGroups.length > 0) && (
                          <label>
                            Aplicar a
                            <select
                              value={alertRuleTargetType}
                              onChange={(event) => {
                                const targetType = event.target.value as "vehicle" | "group";
                                setAlertRuleTargetType(targetType);
                                if (targetType === "vehicle") {
                                  const target = alertRuleEditableVehicles[0];
                                  setAlertRuleTargetId(target ? String(target.id) : "");
                                  setAlertRuleValue(
                                    target?.speedLimitKmh == null
                                      ? ""
                                      : String(target.speedLimitKmh),
                                  );
                                } else {
                                  const target = alertRuleEditableGroups[0];
                                  setAlertRuleTargetId(target?.id || "");
                                  setAlertRuleValue(
                                    target?.speed_limit_kmh == null
                                      ? ""
                                      : String(target.speed_limit_kmh),
                                  );
                                }
                              }}
                            >
                              <option value="vehicle">Veículo</option>
                              <option value="group">Grupo</option>
                            </select>
                          </label>
                        )}
                        <label>
                          {alertRuleTargetType === "vehicle" ? "Veículo" : "Grupo"}
                          <select
                            value={alertRuleTargetId}
                            onChange={(event) => {
                              const targetId = event.target.value;
                              setAlertRuleTargetId(targetId);
                              if (alertRuleTargetType === "vehicle") {
                                const target = alertRuleEditableVehicles.find(
                                  (device) => String(device.id) === targetId,
                                );
                                setAlertRuleValue(
                                  target?.speedLimitKmh == null
                                    ? ""
                                    : String(target.speedLimitKmh),
                                );
                              } else {
                                const target = alertRuleEditableGroups.find(
                                  (group) => group.id === targetId,
                                );
                                setAlertRuleValue(
                                  target?.speed_limit_kmh == null
                                    ? ""
                                    : String(target.speed_limit_kmh),
                                );
                              }
                            }}
                            required
                          >
                            {alertRuleTargetType === "vehicle"
                              ? alertRuleEditableVehicles.map((device) => (
                                  <option key={device.id} value={String(device.id)}>
                                    {device.plate || device.name}
                                  </option>
                                ))
                              : alertRuleEditableGroups.map((group) => (
                                  <option key={group.id} value={group.id}>
                                    {group.name}
                                  </option>
                                ))}
                          </select>
                        </label>
                        <label>
                          Limite de velocidade (km/h)
                          <input
                            type="number"
                            min={1}
                            max={300}
                            step={1}
                            inputMode="numeric"
                            value={alertRuleValue}
                            onChange={(event) => setAlertRuleValue(event.target.value)}
                            aria-label="Limite de velocidade em km/h"
                            required
                          />
                          <span className="section-note">Inteiro de 1 a 300 km/h.</span>
                        </label>
                        <div className="vehicle-form-actions">
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={alertRuleSaving}
                            onClick={() => setAlertRuleFormOpen(false)}
                          >
                            Cancelar
                          </button>
                          <button
                            type="submit"
                            className="primary-button"
                            disabled={alertRuleSaving || !alertRuleTargetId}
                          >
                            {alertRuleSaving ? "A guardar…" : "Guardar regra"}
                          </button>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={
                              alertRuleSaving ||
                              !alertRuleTargetId ||
                              alertRuleValue.trim() === ""
                            }
                            onClick={() => void saveSpeedLimitRule(true)}
                          >
                            Remover limite
                          </button>
                        </div>
                      </form>
                    ) : alertRuleEditableVehicles.length === 0 &&
                      alertRuleEditableGroups.length === 0 ? (
                      <p className="alert-rule-permission-note">
                        Sem permissões para criar ou editar limites de velocidade.
                      </p>
                    ) : null}
                  </section>
                  <section className="alert-rule-list-section">
                    <div className="alert-rule-heading">
                      <div>
                        <p className="eyebrow">REGRAS ACTIVAS</p>
                        <h2>Limites configurados</h2>
                      </div>
                    </div>
                    {groupsLoading ? (
                      <p className="section-note" role="status">A carregar grupos…</p>
                    ) : configuredSpeedLimitRules.length === 0 ? (
                      <EmptyState
                        compact
                        icon={<CircleGauge size={24} />}
                        title="Nenhuma regra configurada"
                        description="Os limites explícitos por veículo ou grupo aparecerão aqui."
                      />
                    ) : (
                      <div className="alert-rule-list">
                        {configuredSpeedLimitRules.map((rule) => (
                          <article className="alert-rule-item" key={rule.id}>
                            <div>
                              <strong>{rule.label}</strong>
                              <span>{rule.targetType === "vehicle" ? "Veículo" : "Grupo"}</span>
                            </div>
                            <b>{rule.limitKmh} km/h</b>
                            {rule.canEdit && (
                              <button
                                type="button"
                                className="secondary-button"
                                onClick={() => openAlertRuleEditor(
                                  rule.targetType,
                                  rule.targetId,
                                  rule.limitKmh,
                                )}
                              >
                                Editar
                              </button>
                            )}
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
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
              {canManageUsers() && (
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
                  <button
                    type="button"
                    role="tab"
                    aria-selected={usersActiveTab === "organizations"}
                    className={usersActiveTab === "organizations" ? "active" : ""}
                    onClick={() => setUsersActiveTab("organizations")}
                  >
                    Organizações
                  </button>
                </div>
              )}
              {canManageUsers() && (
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
              {canManageUsers() && usersActiveTab === "users" && (
                <div className="section-tabs user-status-tabs" role="tablist" aria-label="Estado das contas">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={userStatusTab === "active"}
                    className={userStatusTab === "active" ? "active" : ""}
                    onClick={() => setUserStatusTab("active")}
                  >
                    Ativos ({activeFleetUserCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={userStatusTab === "blocked"}
                    className={userStatusTab === "blocked" ? "active" : ""}
                    onClick={() => setUserStatusTab("blocked")}
                  >
                    Bloqueados ({blockedFleetUserCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={userStatusTab === "deleted"}
                    className={userStatusTab === "deleted" ? "active" : ""}
                    onClick={() => setUserStatusTab("deleted")}
                  >
                    Eliminados ({deletedFleetUserCount})
                  </button>
                </div>
              )}
              {canManageUsers() && usersActiveTab === "organizations" && (
                <div className="organization-group-layout">
                  <div className="organizations-list">
                    <strong>Organizações</strong>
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
                    ) : organizations.length === 0 ? (
                      <EmptyState
                        compact
                        icon={<Users size={24} />}
                        title="Sem organizações"
                        description="Ainda não existem organizações para apresentar."
                        action={canManageUsers() ? (
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => setOrganizationCreateOpen(true)}
                          >
                            Nova organização
                          </button>
                        ) : undefined}
                      />
                    ) : organizations.map((organization) => (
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
                          {organization.archived_at
                            ? "Arquivada"
                            : organization.status === "active"
                              ? "Activa"
                              : "Suspensa"}
                          {" · Plano "}
                          {organization.planCode || "não atribuído"}
                        </span>
                        {accessRoleCode === "developer" && (
                          <label>
                            Plano
                            <select
                              value={organization.planId || ""}
                              disabled={
                                Boolean(organization.archived_at) ||
                                planOptionsLoading ||
                                Boolean(planOptionsError)
                              }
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
                        )}
                        {(accessRoleCode === "developer" ||
                          (accessRoleCode === "owner" &&
                            organization.id !== accessOrganizationId)) && (
                          <button
                            type="button"
                            className="account-action-button"
                            disabled={organizationActionId === organization.id}
                            onClick={() => void changeOrganizationArchiveState(organization)}
                          >
                            {organizationActionId === organization.id
                              ? organization.archived_at
                                ? "A restaurar…"
                                : "A arquivar…"
                              : organization.archived_at
                                ? "Restaurar"
                                : "Arquivar"}
                          </button>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              )}
              {usersActiveTab === "users" && (usersLoading ? (
                <div className="section-placeholder"><p>Carregando utilizadores…</p></div>
              ) : usersLoadError ? (
                <EmptyState
                  icon={<Users size={28} />}
                  title="Não foi possível carregar utilizadores"
                  description={usersLoadError}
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
              ) : usersForStatus.length === 0 ? (
                <EmptyState
                  icon={<Users size={28} />}
                  title={
                    userStatusTab === "deleted"
                      ? "Sem contas eliminadas"
                      : userStatusTab === "blocked"
                        ? "Sem contas bloqueadas"
                        : "Sem utilizadores ativos"
                  }
                  description={
                    userStatusTab === "deleted"
                      ? "As contas eliminadas logicamente aparecerão aqui."
                      : userStatusTab === "blocked"
                        ? "As contas bloqueadas aparecerão aqui até serem desbloqueadas."
                        : "Ainda não existem contas ativas para apresentar."
                  }
                  action={canManageUsers() && userStatusTab === "active" ? (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={openUserCreateDrawer}
                    >
                      Novo utilizador
                    </button>
                  ) : undefined}
                />
              ) : (
                <div className="user-list">
                  {usersForStatus.map((user) => (
                    <article className="user-card" key={user.id}>
                      <button
                        type="button"
                        className="user-avatar user-overview-avatar"
                        aria-label={`Abrir overview de ${user.displayName || user.email || "utilizador"}`}
                        onClick={() => openUserOverview(user)}
                      >
                        {(user.displayName || user.email || "U").charAt(0).toUpperCase()}
                      </button>
                      <div className="user-main">
                        <button
                          type="button"
                          className="user-overview-name"
                          onClick={() => openUserOverview(user)}
                        >
                          {user.displayName || user.email || "Utilizador"}
                        </button>
                        <span>{user.email || "Email indisponível"}</span>
                      </div>
                      <span className="user-role">{getRoleLabel(user.role)}</span>
                      <span className="user-device-count">
                        {user.role === "developer"
                          ? "Global"
                          : user.role === "owner"
                            ? "Organização + descendentes"
                            : `${user.deviceIds.length} veículo${user.deviceIds.length === 1 ? "" : "s"}`}
                      </span>
                      <span className={`user-state${user.deletedAt ? " deleted" : user.disabled ? " disabled" : ""}`}>
                        <span>{user.deletedAt ? "Eliminado" : user.disabled ? "Bloqueado" : "Ativo"}</span>
                        {user.disabled && !user.deletedAt && (
                          <small>
                            {user.blockedUntil
                              ? `Até ${new Date(user.blockedUntil).toLocaleString("pt-PT")}`
                              : "Indeterminado"}
                          </small>
                        )}
                      </span>
                      {canManageUsers() && (
                        <div className="user-actions">
                          <button type="button" onClick={() => openUserOverview(user)}>
                            Overview
                          </button>
                          {userStatusTab !== "deleted" && (
                            <>
                              <button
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
                              </button>
                              {user.role !== "developer" && (
                                userStatusTab === "blocked" ? (
                                  <button
                                    type="button"
                                    className="account-action-button"
                                    disabled={accountActionUserId === user.id}
                                    onClick={() => void unblockUser(user)}
                                  >
                                    {accountActionUserId === user.id ? "A desbloquear…" : "Desbloquear"}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="account-action-button"
                                    onClick={() => {
                                      setBlockDurationDays("7");
                                      setBlockIndefinite(false);
                                      setAccountLifecycleError("");
                                      setAccountLifecycleDialog({ action: "block", user });
                                    }}
                                  >
                                    Bloquear
                                  </button>
                                )
                              )}
                              {user.role !== "developer" && (
                                <button
                                  type="button"
                                  className="account-action-button danger"
                                  onClick={() => {
                                    if (accessRoleCode !== "developer") {
                                      showFeedback(
                                        "error",
                                        "A eliminação de contas é reservada ao Programador. Contacte o Programador.",
                                      );
                                      return;
                                    }
                                    setDeletionReason("");
                                    setAccountLifecycleError("");
                                    setAccountLifecycleDialog({ action: "delete", user });
                                  }}
                                >
                                  Eliminar
                                </button>
                              )}
                            </>
                          )}
                          {userStatusTab === "deleted" && user.role !== "developer" && (
                            <button
                              type="button"
                              className="account-action-button"
                              disabled={accountActionUserId === user.id}
                              onClick={() => void restoreUser(user)}
                            >
                              {accessRoleCode !== "developer"
                                ? "Contactar Programador"
                                : accountActionUserId === user.id
                                  ? "A restaurar…"
                                  : "Restaurar"}
                            </button>
                          )}
                        </div>
                      )}
                      {user.deletedAt && (
                        <details className="user-deletion-history">
                          <summary>Ver motivo da eliminação</summary>
                          <p>{user.deletionReason || "Motivo não registado."}</p>
                        </details>
                      )}
                    </article>
                  ))}
                </div>
              ))}
            </div>
          ) : activeSection === "geofences" ? (
            <div className="geofence-layout">
              {hasAccess("geofences.create") && (
                <form className="geofence-form" onSubmit={saveGeofence}>
                  <label>
                    Nome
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
                      Área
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
                      Veículos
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
                  <button type="submit" className="primary-button" disabled={!geofenceDraftArea}>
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
                  state="parked"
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
                    <h2>Email</h2>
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
                    <h2>WhatsApp</h2>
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
                  <h2>{selectedDevice?.plate || selectedDevice?.name || "Mapa da frota"}</h2>
                </div>
                <span
                  className={`status ${selectedDevice
                    ? selectedVehicleDisplayState
                    : "unknown"}`}
                >
                  {selectedDevice
                    ? getVehicleDisplayStateLabel(selectedVehicleDisplayState)
                    : "Sem veículos"}
                </span>
              </div>
              {mapMarkerVehicles.length > 0 ? (
                <TrackerMap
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
                  state={selectedVehicleDisplayState}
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
                <select
                  value={vehicleStateFilter}
                  onChange={(event) =>
                    setVehicleStateFilter(
                      event.target.value as typeof vehicleStateFilter,
                    )
                  }
                  aria-label="Filtrar veículos por estado"
                >
                  <option value="all">Todos os estados</option>
                  <option value="moving">Em movimento</option>
                  <option value="parked">Parado</option>
                  <option value="idle">Ocioso</option>
                  <option value="offline">Offline / sem dados actuais</option>
                </select>
                {hasAccess("groups.view") && vehicleGroups.length > 0 && (
                  <select
                    value={mapGroupFilter}
                    onChange={(event) => setMapGroupFilter(event.target.value)}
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
                    const state = getVehicleDisplayState(position, device.status);
                    const positionTime = position?.fixTime || device.lastUpdate;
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
                            <span className={!device.plate ? "no-plate" : ""}>
                              {device.plate || "Sem matrícula"}
                            </span>
                            <span className={`device-state-label ${state}`}>
                              <i aria-hidden="true" />
                              {getVehicleDisplayStateLabel(state)}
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
                speedLimitKmh={profileSpeedLimitKmh}
                speedLimitSource={profileSpeedLimitSource}
                onManageSpeedLimit={
                  profileShowAlerts &&
                  (hasAccess("vehicles.edit") || (
                    Boolean(profileGroup) && hasAccess("groups.edit")
                  ))
                    ? () => openAlertRuleForDevice(viewingVehicle)
                    : undefined
                }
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
      {vehicleFormOpen && (
        <Drawer
          open={vehicleFormOpen}
          eyebrow="CADASTRO DA FROTA"
          title="Novo veículo"
          closeLabel="Fechar formulário"
          onClose={() => setVehicleFormOpen(false)}
        >
            <form className="vehicle-form" onSubmit={saveVehicle}>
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
                  {organizations
                    .filter((organization) => !organization.archived_at)
                    .map((organization) => (
                    <option key={organization.id} value={organization.id}>{organization.name}</option>
                  ))}
                </select>
              </label>
              <label>Chassis<input name="chassis" maxLength={100} /></label>
              <label>SIM / telefone<input name="simPhone" maxLength={50} /></label>
              <p className="section-note vehicle-alert-settings-note">
                Os limites e regras de velocidade são geridos na aba Alertas após o cadastro.
              </p>
              <label className="vehicle-photo-field">Foto (URL opcional)<input name="photoUrl" type="url" placeholder="https://..." /></label>
              {vehicleFormError && <p className="form-error">{vehicleFormError}</p>}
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
            <form className="vehicle-form" onSubmit={updateVehicle}>
              <label>Nome*<input name="name" required defaultValue={editingVehicle.name} /></label>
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
              {hasAccess("alerts.view") && (
                <section className="vehicle-alert-settings-note" aria-label="Alertas do veículo">
                  <div>
                    <strong>Alertas</strong>
                    <span>
                      {editingVehicleSpeedRule || "Sem alertas configurados"}
                    </span>
                  </div>
                  {(hasAccess("vehicles.edit") || hasAccess("groups.edit")) && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => openAlertRuleForDevice(editingVehicle)}
                    >
                      Gerir alertas deste veículo
                    </button>
                  )}
                </section>
              )}
              <label className="vehicle-photo-field">Foto (URL opcional)<input name="photoUrl" type="url" defaultValue={editingVehicle.photoUrl || ""} /></label>
              {vehicleEditError && <p className="form-error">{vehicleEditError}</p>}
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
      {userOverviewTarget && (
        <Drawer
          open
          eyebrow="GESTÃO DE ACESSOS"
          title={`Overview de ${userOverviewTarget.displayName || userOverviewTarget.email || "utilizador"}`}
          closeLabel="Fechar overview do utilizador"
          className="user-overview-drawer"
          onClose={() => setUserOverviewTarget(null)}
        >
          <div className="user-overview-content">
            <section>
              <h3>Perfil</h3>
              <dl className="user-overview-fields">
                <div>
                  <dt>Nome</dt>
                  <dd>{userOverviewTarget.displayName || "Não configurado"}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd>{userOverviewTarget.email || "Email indisponível"}</dd>
                </div>
                <div>
                  <dt>Contacto</dt>
                  <dd>{userOverviewTarget.contact || "Não configurado"}</dd>
                </div>
                <div>
                  <dt>Papel</dt>
                  <dd>{getRoleLabel(userOverviewTarget.role)}</dd>
                </div>
              </dl>
            </section>
            <section>
              <h3>Veículos atribuídos</h3>
              {devices.filter((device) =>
                userOverviewTarget.deviceIds.includes(device.id),
              ).length > 0 ? (
                <ul className="user-overview-list">
                  {devices
                    .filter((device) => userOverviewTarget.deviceIds.includes(device.id))
                    .map((device) => (
                      <li key={device.id}>
                        {hasAccess("vehicles.view") ? (
                          <button
                            type="button"
                            onClick={() => openVehicleFromUserOverview(device)}
                          >
                            {device.plate || device.name}
                          </button>
                        ) : (
                          <span>{device.plate || device.name}</span>
                        )}
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="user-overview-empty">Sem veículos atribuídos visíveis.</p>
              )}
            </section>
            <section>
              <h3>Ações recentes</h3>
              {!userOverviewCanViewAudit ? (
                <p className="user-overview-empty">
                  Sem permissão para consultar ações recentes.
                </p>
              ) : userOverviewAuditLoading ? (
                <p className="user-overview-empty" role="status">A carregar ações…</p>
              ) : userOverviewAuditError ? (
                <p className="user-overview-empty error" role="alert">
                  {userOverviewAuditError}
                </p>
              ) : userOverviewAuditEntries.length === 0 ? (
                <p className="user-overview-empty">Ainda não há ações registadas.</p>
              ) : (
                <ul className="user-overview-list">
                  {userOverviewAuditEntries.map((entry) => (
                    <li key={entry.id}>
                      <strong>{getAuditActionLabel(entry.action)}</strong>
                      <span>
                        {getAuditEntityLabel(entry.entity_type)} · {formatRelativeTime(entry.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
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
            <form className="vehicle-form" onSubmit={updateUser}>
              <label>
                Nome
                <input name="displayName" required defaultValue={editingUser.displayName || ""} />
              </label>
              <label>
                Papel
                <select name="role" defaultValue={editingUser.role}>
                  <option value="owner">Dono</option>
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
                    Sem veículos selecionados, o utilizador não terá acesso a veículos atribuídos. Dono vê a frota activa da própria organização e das descendentes.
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
              {userEditError && <p className="form-error">{userEditError}</p>}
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
                      <option value="consulta">Consulta</option>
                      <option value="operacional">Operacional</option>
                      <option value="completo">Completo</option>
                    </select>
                  </label>
                  <p className="section-note">
                    Um preset substitui as permissões selecionadas ao guardar. Os limites do plano da organização continuam a prevalecer.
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
        {organizationCreateOpen && (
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
                ) : (
                  <p className="user-password-notice organization-plan-notice">
                    A organização-filha herdará automaticamente o plano da organização-mãe.
                  </p>
                )}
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
          onClose={() => {
            setUserCreateOpen(false);
            setUserCreateError("");
            setUserCreateDeviceIds([]);
          }}
        >
          <div className="user-edit-tabs user-create-tabs" role="tablist" aria-label="Secções do novo utilizador">
            <button
              type="button"
              role="tab"
              id="user-create-tab-user"
              aria-selected={userCreateTab === "user"}
              aria-controls="user-create-panel-user"
              className={userCreateTab === "user" ? "active" : ""}
              onClick={() => setUserCreateTab("user")}
            >
              Utilizador
            </button>
            <button
              type="button"
              role="tab"
              id="user-create-tab-permissions"
              aria-selected={userCreateTab === "permissions"}
              aria-controls="user-create-panel-permissions"
              className={userCreateTab === "permissions" ? "active" : ""}
              onClick={() => setUserCreateTab("permissions")}
            >
              Permissões
            </button>
          </div>
          <form className="vehicle-form user-create-form" onSubmit={createUser}>
            <section
              id="user-create-panel-user"
              className="user-create-panel"
              role="tabpanel"
              aria-labelledby="user-create-tab-user"
              hidden={userCreateTab !== "user"}
            >
              <label>
                Nome
                <input name="displayName" required minLength={2} maxLength={100} autoComplete="name" />
              </label>
              <label>
                Email
                <input name="email" type="email" required autoComplete="email" />
              </label>
              <label>
                Papel
                <span className="user-role-control">
                  <select
                    name="role"
                    value={userCreateRole}
                    onChange={(event) => {
                      const role = event.target.value === "owner" ? "owner" : "manager";
                      const preset = role === "owner" ? "completo" : "operacional";
                      setUserCreateRole(role);
                      setUserCreatePreset(preset);
                      setUserCreatePlaybackMaxDays(role === "owner" ? 30 : 7);
                    }}
                  >
                    <option value="owner">Dono</option>
                    <option value="manager">Gestor</option>
                  </select>
                  <InfoTip label="Sobre os papéis">
                    O Dono pode criar utilizadores dentro do âmbito da sua organização. O Gestor não cria contas; recebe acesso operacional aos veículos atribuídos.
                  </InfoTip>
                </span>
              </label>
              {(accessRoleCode === "developer" ||
                (accessRoleCode === "owner" && organizations.length > 1)) && (
                <label>
                  Organização
                  <select name="organizationId" required defaultValue="">
                    <option value="" disabled>Escolha uma organização</option>
                    {organizations
                      .filter((organization) => !organization.archived_at)
                      .map((organization) => (
                        <option key={organization.id} value={organization.id}>
                          {organization.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {accessRoleCode === "developer" &&
                !organizations.some((organization) => !organization.archived_at) && (
                  <p className="form-error" role="alert">
                    Não há organizações activas disponíveis. Crie ou restaure uma antes de criar utilizadores.
                  </p>
                )}
              {accessRoleCode === "owner" &&
                !organizations.some((organization) =>
                  organization.id === accessOrganizationId && !organization.archived_at
                ) && (
                  <p className="form-error" role="alert">
                    A sua conta não está associada a uma organização activa. Contacte o Programador.
                  </p>
                )}
              <label>
                Senha inicial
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
                Confirmar senha
                <input
                  name="passwordConfirmation"
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
            </section>
            <section
              id="user-create-panel-permissions"
              className="user-create-panel"
              role="tabpanel"
              aria-labelledby="user-create-tab-permissions"
              hidden={userCreateTab !== "permissions"}
            >
              <fieldset className="user-device-picker">
                <legend>Preset e permissões</legend>
                <label>
                  Preset
                  <select
                    name="preset"
                    value={userCreatePreset}
                    onChange={(event) => {
                      const preset = event.target.value;
                      setUserCreatePreset(preset);
                      setUserCreatePlaybackMaxDays(
                        preset === "completo" ? 30 : preset === "operacional" ? 7 : 0,
                      );
                    }}
                  >
                    <option value="">Personalizado</option>
                    <option value="consulta">Consulta</option>
                    <option value="operacional">Operacional</option>
                    {userCreateRole === "owner" && <option value="completo">Completo</option>}
                  </select>
                </label>
                <p className="section-note">
                  O preset define as permissões gerais; em Personalizado, escolha-as manualmente. O plano da organização continua a prevalecer.
                </p>
                <div className="user-device-options">
                  {userPermissionOptions.map(([permission, label]) => (
                    <label className="user-device-option" key={permission}>
                      <input
                        type="checkbox"
                        name="permissions"
                        value={permission}
                        disabled={Boolean(userCreatePreset)}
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
                  value={userCreatePlaybackMaxDays}
                  onChange={(event) => setUserCreatePlaybackMaxDays(Number(event.target.value))}
                />
              </label>
              <fieldset className="user-device-picker">
                <legend>
                  Veículos atribuídos
                  <InfoTip label="Sobre veículos atribuídos">
                    Sem veículos selecionados, o utilizador não terá acesso a veículos atribuídos. Dono vê a frota activa da própria organização e das descendentes.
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
            </section>
              <p className="user-password-notice">
                A conta será ativada imediatamente e não será enviado convite por email. Entregue a senha inicial por um canal seguro.
              </p>
              {userCreateError && <p className="form-error">{userCreateError}</p>}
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
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={
                    userCreateSaving ||
                    (accessRoleCode === "developer" &&
                      !organizations.some((organization) => !organization.archived_at)) ||
                    (accessRoleCode === "owner" &&
                      !organizations.some((organization) =>
                        organization.id === accessOrganizationId &&
                        !organization.archived_at
                      ))
                  }
                >
                  {userCreateSaving ? "Criando…" : "Criar utilizador"}
                </button>
              </div>
            </form>
        </Drawer>
      )}
      {profileDrawerOpen && (
        <Drawer
          open
          eyebrow="CONTA"
          title="Editar perfil"
          closeLabel="Fechar edição de perfil"
          onClose={() => setProfileDrawerOpen(false)}
        >
          <form className="vehicle-form" onSubmit={saveOwnProfile}>
            <label>
              Nome
              <input
                required
                minLength={2}
                maxLength={100}
                value={profileNameInput}
                onChange={(event) => setProfileNameInput(event.target.value)}
              />
            </label>
            <label>
              Email
              <input
                type="email"
                value={profileEmailInput}
                onChange={(event) => setProfileEmailInput(event.target.value)}
              />
            </label>
            <label>
              Contacto
              <input
                value={profileContactInput}
                maxLength={40}
                onChange={(event) => setProfileContactInput(event.target.value)}
              />
            </label>
            <label>
              WhatsApp
              <input
                value={profileWhatsAppInput}
                maxLength={40}
                onChange={(event) => setProfileWhatsAppInput(event.target.value)}
              />
            </label>
            <div className="vehicle-form-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setProfileDrawerOpen(false)}
              >
                Cancelar
              </button>
              <button type="submit" className="primary-button" disabled={profileSaving}>
                {profileSaving ? "A guardar…" : "Guardar perfil"}
              </button>
            </div>
          </form>
        </Drawer>
      )}
      {accountDrawerOpen && (
        <Drawer
          open
          eyebrow="CONTA"
          title="Gerir conta"
          closeLabel="Fechar gestão de conta"
          onClose={() => setAccountDrawerOpen(false)}
        >
          <div className="vehicle-form">
            <label>
              Nova password
              <input
                type="password"
                minLength={12}
                value={accountPassword}
                autoComplete="new-password"
                onChange={(event) => setAccountPassword(event.target.value)}
              />
            </label>
            <label>
              Confirmar password
              <input
                type="password"
                minLength={12}
                value={accountPasswordConfirmation}
                autoComplete="new-password"
                onChange={(event) => setAccountPasswordConfirmation(event.target.value)}
              />
            </label>
            <div className="vehicle-form-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={accountSaving}
                onClick={() => void revokeOwnSessions()}
              >
                Terminar todas as sessões
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={accountSaving}
                onClick={() => void changeOwnPassword()}
              >
                {accountSaving ? "A guardar…" : "Alterar password"}
              </button>
            </div>
          </div>
        </Drawer>
      )}
      <ConfirmDialog
        open={Boolean(accountLifecycleDialog)}
        title={accountLifecycleDialog?.action === "delete"
          ? "Eliminar conta"
          : "Bloquear conta"}
        description={accountLifecycleDialog?.action === "delete"
          ? "A eliminação é lógica: o perfil e o histórico ficam preservados, e o email continua reservado. Só o Programador pode restaurar a conta."
          : "O utilizador perde acesso e as sessões atuais são invalidadas. O bloqueio expira automaticamente após o período escolhido."}
        confirmLabel={accountLifecycleDialog?.action === "delete" ? "Eliminar conta" : "Bloquear conta"}
        destructive={accountLifecycleDialog?.action === "delete"}
        confirmDisabled={accountLifecycleSaving}
        onConfirm={() => void submitAccountLifecycleAction()}
        onCancel={() => {
          if (!accountLifecycleSaving) {
            setAccountLifecycleDialog(null);
            setAccountLifecycleError("");
          }
        }}
      >
        {accountLifecycleDialog?.action === "block" ? (
          <>
            <label className="account-lifecycle-field">
              Duração do bloqueio (dias)
              <input
                type="number"
                min={1}
                max={365}
                required={!blockIndefinite}
                value={blockDurationDays}
                disabled={blockIndefinite || accountLifecycleSaving}
                onChange={(event) => setBlockDurationDays(event.target.value)}
              />
            </label>
            <label className="account-lifecycle-checkbox">
              <input
                type="checkbox"
                checked={blockIndefinite}
                disabled={accountLifecycleSaving}
                onChange={(event) => setBlockIndefinite(event.target.checked)}
              />
              Bloqueio por tempo indeterminado.
            </label>
            <p className="section-note">A duração máxima é 365 dias.</p>
          </>
        ) : accountLifecycleDialog?.action === "delete" ? (
          <label className="account-lifecycle-field">
            Motivo da eliminação
            <textarea
              value={deletionReason}
              minLength={3}
              maxLength={500}
              rows={3}
              required
              disabled={accountLifecycleSaving}
              onChange={(event) => setDeletionReason(event.target.value)}
            />
          </label>
        ) : null}
        {accountLifecycleError && (
          <p className="form-error" role="alert">{accountLifecycleError}</p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(remoteCommandRequest)}
        title={remoteCommandRequest?.type === "engineStop"
          ? "Confirmar bloqueio remoto"
          : "Confirmar retoma do motor"}
        description={remoteCommandRequest?.type === "engineStop"
          ? "O bloqueio remoto só pode ser pedido com o veículo parado num local seguro. A aceitação do pedido não confirma a execução do relé."
          : "Confirme a retoma do motor e registe o motivo da operação."}
        confirmLabel={remoteCommandSaving ? "A enviar…" : "Enviar comando"}
        destructive={remoteCommandRequest?.type === "engineStop"}
        confirmDisabled={remoteCommandSaving || remoteCommandReason.trim().length < 3}
        onConfirm={() => void confirmRemoteCommand()}
        onCancel={() => {
          if (remoteCommandSaving) return;
          setRemoteCommandRequest(null);
          setRemoteCommandReason("");
        }}
      >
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
