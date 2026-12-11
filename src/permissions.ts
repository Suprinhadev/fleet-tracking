import type { LiveMessage } from "./types.js";

export type PermissionUser = {
  role: string;
  deviceIds: number[];
  organizationId?: string | null;
  organizationIds?: string[];
  effectivePermissions?: string[];
  playbackMaxDays?: number;
  excludedDeviceIds?: number[];
};

export type AssignableUserRole = "owner" | "manager" | "dispatcher" | "viewer";

export type OrganizationDeviceRow = {
  traccar_device_id: number;
  organization_id: string | null;
  customer_organization_id: string | null;
  deleted_at?: string | null;
};

const assignableUserRoles: AssignableUserRole[] = [
  "owner",
  "manager",
  "dispatcher",
  "viewer",
];

export const ROLE_BASE_PERMISSIONS: Record<string, string[]> = {
  developer: [
    "map.view","vehicles.view","vehicles.create","vehicles.edit","vehicles.export",
    "playback.view","trips.view","trips.export","alerts.view","alerts.acknowledge","alerts.export",
    "reports.view","reports.export","geofences.view","geofences.create","geofences.edit","geofences.delete",
    "groups.view","groups.create","groups.edit","groups.manage","users.manage","audit.view",
    "sensitive.imei","sensitive.sim","sensitive.chassis","sensitive.technical","sensitive.export",
    "support.global_view","platform.manage_plans",
  ],
  owner: [
    "map.view","vehicles.view","vehicles.create","vehicles.edit","vehicles.export",
    "playback.view","trips.view","trips.export","alerts.view","alerts.acknowledge","alerts.export",
    "reports.view","reports.export","geofences.view","geofences.create","geofences.edit","geofences.delete",
    "groups.view","groups.create","groups.edit","groups.manage","users.manage","audit.view",
  ],
  manager: [
    "map.view","vehicles.view","playback.view","trips.view","alerts.view","alerts.acknowledge",
    "reports.view","geofences.view","groups.view",
  ],
  dispatcher: [
    "map.view","vehicles.view","playback.view","trips.view","alerts.view","reports.view","geofences.view","groups.view",
  ],
  viewer: [
    "map.view","vehicles.view","trips.view","alerts.view","reports.view","geofences.view","groups.view",
  ],
};

export function getEffectivePermissions(
  role: string,
  planModules: string[],
  planLimits: Record<string, unknown>,
  adjustedPermissions: string[],
  userPermissionRowExists: boolean,
  planAssigned = true,
): string[] {
  const base = new Set(ROLE_BASE_PERMISSIONS[role] || []);
  if (role !== "developer" && !planAssigned) return [];
  if (!userPermissionRowExists) {
    adjustedPermissions = Array.from(base);
  }
  const adjusted = new Set(adjustedPermissions);
  const modules = new Set(planModules);
  const candidates = new Set([
    ...base,
    ...adjusted,
  ]);
  const effective = Array.from(candidates).filter((permission) => {
    if (adjustedPermissions.length === 0 && userPermissionRowExists) return false;
    if (!adjusted.has(permission)) return false;
    if (
      permission === "playback.view" &&
      typeof planLimits.playbackDays === "number" &&
      planLimits.playbackDays <= 0
    ) return false;
    const module = permission.split(".")[0];
    if (module === "engine") {
      return role === "developer" || role === "owner";
    }
    if (module === "sensitive") {
      return role === "developer" ||
        (role === "owner" && adjusted.has(permission) && modules.has("vehicles"));
    }
    if (module === "support" || module === "platform") {
      return role === "developer";
    }
    return role === "developer" || modules.has(module);
  });
  if (planLimits.exports === false) {
    return effective.filter((permission) => !permission.includes(".export"));
  }
  return effective;
}

export function hasPermission(appUser: PermissionUser, permission: string) {
  if (appUser.role === "developer" && appUser.effectivePermissions === undefined) {
    return ROLE_BASE_PERMISSIONS.developer.includes(permission);
  }
  return (appUser.effectivePermissions || []).includes(permission);
}

export function getPlaybackRangeError(
  appUser: PermissionUser,
  from: string,
  to: string,
  now = Date.now(),
): string | null {
  if (appUser.role === "developer") return null;
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
    return "Intervalo de reprodução inválido";
  }

  const localOffsetMs = 2 * 60 * 60 * 1000;
  const todayStart = new Date(now + localOffsetMs);
  todayStart.setUTCHours(0, 0, 0, 0);
  const localDayStart = todayStart.getTime() - localOffsetMs;
  if (toMs > now + 60_000) {
    return "O intervalo de reprodução não pode terminar no futuro";
  }
  const hasPlayback = hasPermission(appUser, "playback.view");
  if (!hasPlayback && fromMs < localDayStart) {
    return "Reprodução histórica não incluída nas permissões do utilizador";
  }

  const maxDays = typeof appUser.playbackMaxDays === "number"
    ? appUser.playbackMaxDays
    : 0;
  const cutoff = localDayStart -
    Math.max(0, maxDays - 1) * 24 * 60 * 60 * 1000;
  if (fromMs < cutoff) {
    if (maxDays === 0) {
      return "Reprodução histórica não incluída no plano ou nas permissões do utilizador";
    }
    return `O plano permite no máximo ${maxDays} dias de reprodução`;
  }
  return null;
}

export function canManageOrganization(
  appUser: PermissionUser,
  organizationId: string,
) {
  if (appUser.role === "developer") return true;
  const organizationIds = appUser.organizationIds?.length
    ? appUser.organizationIds
    : appUser.organizationId
      ? [appUser.organizationId]
      : [];
  return appUser.role === "owner" && organizationIds.includes(organizationId);
}

export function canArchiveOrganization(
  appUser: PermissionUser,
  organizationId: string,
) {
  return canManageOrganization(appUser, organizationId) &&
    !(appUser.role === "owner" && appUser.organizationId === organizationId);
}

export function canManageVehicleOrganizations(
  appUser: PermissionUser,
  organizationId?: string | null,
  customerOrganizationId?: string | null,
) {
  return [organizationId, customerOrganizationId].every(
    (id) => id === undefined || id === null || canManageOrganization(appUser, id),
  );
}

export function isAdministrator(role: string) {
  return role === "developer";
}

export function canViewDevice(appUser: PermissionUser, deviceId: number) {
  return isAdministrator(appUser.role) ||
    (Number.isSafeInteger(deviceId) && appUser.deviceIds.includes(deviceId));
}

export function filterAllowedDevices<T extends { id: number }>(
  appUser: PermissionUser,
  devices: T[],
): T[] {
  if (isAdministrator(appUser.role)) return devices;
  return devices.filter((device) => appUser.deviceIds.includes(device.id));
}

export function filterDeviceIdsToOrganizationTree(
  deviceIds: number[],
  vehicles: OrganizationDeviceRow[],
  organizationIds: string[],
): number[] {
  const allowedOrganizations = new Set(organizationIds);
  const allowedVehicles = new Set(
    vehicles
      .filter((vehicle) =>
        !vehicle.deleted_at &&
        ((vehicle.organization_id && allowedOrganizations.has(vehicle.organization_id)) ||
          (vehicle.customer_organization_id &&
            allowedOrganizations.has(vehicle.customer_organization_id))),
      )
      .map((vehicle) => Number(vehicle.traccar_device_id)),
  );
  return [...new Set(deviceIds)].filter((deviceId) => allowedVehicles.has(deviceId));
}

export function canManageUser(
  appUser: PermissionUser,
  target: { role: string; organizationId: string | null },
) {
  if (appUser.role === "developer") return true;
  return target.role !== "developer" &&
    target.organizationId !== null &&
    canManageOrganization(appUser, target.organizationId);
}

export function canManageAccountLifecycle(
  appUser: PermissionUser,
  actorUserId: string,
  targetUserId: string,
  target: { role: string; organizationId: string | null },
) {
  return actorUserId !== targetUserId &&
    target.role !== "developer" &&
    canManageUser(appUser, target);
}

export function canAssignUserRole(actorRole: string, targetRole: string) {
  return (actorRole === "developer" || actorRole === "owner") &&
    assignableUserRoles.some((role) => role === targetRole);
}

function getNumericField(value: unknown, field: "id" | "deviceId"): number | null {
  if (typeof value !== "object" || value === null) return null;
  const fieldValue = Reflect.get(value, field);
  return typeof fieldValue === "number" && Number.isSafeInteger(fieldValue)
    ? fieldValue
    : null;
}

export function filterLiveMessageForUser(
  appUser: PermissionUser,
  message: LiveMessage,
): LiveMessage {
  const permissions = appUser.effectivePermissions;
  if (!permissions && isAdministrator(appUser.role) &&
      !appUser.excludedDeviceIds?.length) {
    return message;
  }
  const canViewMap = !permissions || permissions.includes("map.view");
  const canViewVehicles = !permissions || permissions.includes("vehicles.view");
  const canViewAlerts = !permissions || permissions.includes("alerts.view");
  const administrator = isAdministrator(appUser.role);

  const filterItems = (items: unknown[] | undefined, field: "id" | "deviceId") =>
    items?.filter((item) => {
      const deviceId = getNumericField(item, field);
      return deviceId !== null &&
        !appUser.excludedDeviceIds?.includes(deviceId) &&
        (administrator || canViewDevice(appUser, deviceId));
    });

  return {
    ...(message.devices === undefined || !canViewVehicles
      ? {}
      : { devices: filterItems(message.devices, "id") }),
    ...(message.positions === undefined || !canViewMap
      ? {}
      : { positions: filterItems(message.positions, "deviceId") }),
    ...(message.events === undefined || !canViewAlerts
      ? {}
      : { events: filterItems(message.events, "deviceId") }),
  };
}
