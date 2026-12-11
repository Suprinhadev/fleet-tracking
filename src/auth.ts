import type { Request, Response, NextFunction } from "express";
import { createClient } from "@supabase/supabase-js";
import { config } from "./config.js";
import {
  filterAllowedDevices as filterDevices,
  filterDeviceIdsToOrganizationTree,
} from "./permissions.js";
import { isProvisionedAppProfile } from "./provisioning.js";
import { getEffectivePermissions } from "./permissions.js";
import { hasPermission } from "./permissions.js";
import { getAccountStatus } from "./account-status.js";
import { getSessionClaims, wasTokenRevoked } from "./session-revocation.js";
import {
  getOrganizationSubtreeIds,
  getOrganizationPlanAccess,
  type OrganizationPlanChainRow,
  type OrganizationTreeRow,
} from "./organization-plans.js";

const supabase = createClient(config.supabaseUrl, config.supabaseServiceRoleKey);

export type AppUser = {
  id: string;
  role: AppRole;
  displayName: string | null;
  disabled: boolean;
  organizationId: string | null;
  organizationIds: string[];
  deviceIds: number[];
  effectivePermissions: string[];
  playbackMaxDays: number;
  planCode: string | null;
  planLimits: Record<string, unknown>;
  sessionRevokedAt: string | null;
  planAssigned: boolean;
  accessBlockedReason: "no_plan" | "suspended" | "invalid_hierarchy" | null;
};

export type AppRole =
  | "developer"
  | "owner"
  | "manager"
  | "dispatcher"
  | "viewer";

async function getAppUser(userId: string): Promise<AppUser | null> {
  const [{ data: profile, error: profileError }, { data: assignments, error: assignmentError }] =
    await Promise.all([
      supabase
        .from("app_profiles")
        .select("role, display_name, disabled, blocked_until, deleted_at, organization_id, session_revoked_at")
        .eq("user_id", userId)
        .maybeSingle(),
      supabase
        .from("user_devices")
        .select("traccar_device_id")
        .eq("user_id", userId),
    ]);

  if (
    profileError ||
    assignmentError ||
    !isProvisionedAppProfile(profile)
  ) return null;

  const organizationId =
    typeof profile.organization_id === "string"
      ? profile.organization_id
      : null;

  const [
    { data: userPermission, error: permissionError },
    planChainResult,
    treeResult,
  ] =
    await Promise.all([
      supabase
        .from("user_permissions")
        .select("preset, permissions, playback_max_days, sensitive_permissions")
        .eq("user_id", userId)
        .maybeSingle(),
      profile.role === "developer"
        ? Promise.resolve({ data: [], error: null })
        : organizationId
        ? supabase
            .rpc("get_organization_plan_chain", {
              target_organization_id: organizationId,
            })
        : Promise.resolve({ data: null, error: null }),
      profile.role === "developer" || !organizationId
        ? Promise.resolve({ data: [], error: null })
        : supabase.rpc("get_organization_tree", {
            root_organization_id: organizationId,
          }),
    ]);

  if (permissionError) throw permissionError;
  if (planChainResult.error) throw planChainResult.error;
  if (treeResult.error) throw treeResult.error;

  const treeRows = (treeResult.data || []) as OrganizationTreeRow[];
  if (treeRows.some((row) => row.depth_limit_exceeded)) {
    throw new Error("Organization hierarchy exceeds the supported depth");
  }
  const organizationIds = profile.role === "developer" || !organizationId
    ? []
    : getOrganizationSubtreeIds(organizationId, treeRows);
  let deviceIds: number[] = [];

  if (profile.role !== "developer" && organizationIds.length) {
    const assignedDeviceIds = (assignments || [])
      .map((row) => Number(row.traccar_device_id))
      .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0);
    if (profile.role === "owner" || assignedDeviceIds.length) {
      let vehiclesQuery = supabase
        .from("fleet_vehicles")
        .select("traccar_device_id, organization_id, customer_organization_id, deleted_at")
        .or(
          `organization_id.in.(${organizationIds.join(",")}),customer_organization_id.in.(${organizationIds.join(",")})`,
        )
        .is("deleted_at", null);
      if (profile.role !== "owner") {
        vehiclesQuery = vehiclesQuery.in("traccar_device_id", assignedDeviceIds);
      }
      const { data: vehicles, error: vehiclesError } = await vehiclesQuery;
      if (vehiclesError) throw vehiclesError;
      const requestedDeviceIds = profile.role === "owner"
        ? (vehicles || []).map((vehicle) => Number(vehicle.traccar_device_id))
        : assignedDeviceIds;
      deviceIds = filterDeviceIdsToOrganizationTree(
        requestedDeviceIds,
        (vehicles || []) as Array<{
          traccar_device_id: number;
          organization_id: string | null;
          customer_organization_id: string | null;
          deleted_at: string | null;
        }>,
        organizationIds,
      );
    }
  }

  const planAccess = profile.role === "developer"
    ? {
        planAssigned: true,
        blockedReason: null,
        planCode: null,
        modules: [],
        limits: {},
      }
    : getOrganizationPlanAccess(
        (planChainResult.data || []) as OrganizationPlanChainRow[],
      );
  const planModules = planAccess.modules;
  const planLimits = planAccess.limits;
  const planCode = planAccess.planCode;
  const planAssigned = planAccess.planAssigned;
  const accessBlockedReason = planAccess.blockedReason;

  const adjustedPermissions = [
    ...(Array.isArray(userPermission?.permissions) ? userPermission.permissions : []),
    ...(Array.isArray(userPermission?.sensitive_permissions)
      ? userPermission.sensitive_permissions
      : []),
  ].filter((permission): permission is string => typeof permission === "string");

  const effectivePermissions = getEffectivePermissions(
    profile.role,
    planModules,
    planLimits,
    adjustedPermissions,
    Boolean(userPermission),
    planAssigned,
  );

  const planPlaybackMaxDays = typeof planLimits.playbackDays === "number"
    ? planLimits.playbackDays
    : null;
  const requestedPlaybackMaxDays =
    typeof userPermission?.playback_max_days === "number"
      ? userPermission.playback_max_days
      : null;
  const playbackMaxDays = planPlaybackMaxDays === null
    ? requestedPlaybackMaxDays || 0
    : requestedPlaybackMaxDays === null
      ? planPlaybackMaxDays
      : Math.min(planPlaybackMaxDays, requestedPlaybackMaxDays);

  return {
    id: userId,
    role: profile.role,
    displayName: profile.display_name || null,
    disabled: getAccountStatus(profile) !== "active",
    organizationId,
    organizationIds,
    deviceIds,
    effectivePermissions,
    playbackMaxDays,
    planCode,
    planLimits,
    planAssigned,
    accessBlockedReason,
    sessionRevokedAt:
      typeof profile.session_revoked_at === "string"
        ? profile.session_revoked_at
        : null,
  };
}

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const authorization = req.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing bearer token" });
  }

  const token = authorization.slice("Bearer ".length);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return res.status(401).json({ error: "Invalid bearer token" });
  }

  let appUser: AppUser | null;
  try {
    appUser = await getAppUser(data.user.id);
  } catch (error) {
    console.error("Could not load application access:", (error as Error).message);
    return res.status(503).json({ error: "Could not verify application access" });
  }
  if (!appUser || appUser.disabled) {
    return res.status(403).json({ error: "User is disabled or not provisioned" });
  }
  if (wasTokenRevoked(token, appUser.sessionRevokedAt)) {
    return res.status(401).json({ error: "Session revoked; sign in again" });
  }

  const claims = getSessionClaims(token);
  if (claims?.sessionId) {
    const { error: sessionError } = await supabase
      .from("app_sessions")
      .upsert(
        {
          id: claims.sessionId,
          user_id: data.user.id,
          last_seen_at: new Date().toISOString(),
        },
        { onConflict: "id" },
      );
    if (sessionError) {
      return res.status(503).json({ error: "Could not verify application session" });
    }

    const { data: session, error: lookupError } = await supabase
      .from("app_sessions")
      .select("revoked_at")
      .eq("id", claims.sessionId)
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (lookupError) {
      return res.status(503).json({ error: "Could not verify application session" });
    }
    if (session?.revoked_at) {
      return res.status(401).json({ error: "Session revoked; sign in again" });
    }
  }

  res.locals.authUser = data.user;
  res.locals.appUser = appUser;
  next();
}

export function requireRole(...roles: AppRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const appUser = res.locals.appUser as AppUser | undefined;
    if (!appUser || !roles.includes(appUser.role)) {
      return res.status(403).json({ error: "Insufficient role" });
    }
    next();
  };
}

export function requirePermission(...permissions: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const appUser = res.locals.appUser as AppUser | undefined;
    if (
      appUser &&
      appUser.role !== "developer" &&
      appUser.accessBlockedReason === "no_plan"
    ) {
      return res.status(403).json({
        error: "Organização sem plano. Contacte o suporte.",
      });
    }
    if (
      appUser &&
      appUser.role !== "developer" &&
      appUser.accessBlockedReason === "suspended"
    ) {
      return res.status(403).json({
        error: "Organização suspensa. Contacte o suporte.",
      });
    }
    if (
      appUser &&
      appUser.role !== "developer" &&
      appUser.accessBlockedReason === "invalid_hierarchy"
    ) {
      return res.status(403).json({
        error: "Hierarquia da organização inválida. Contacte o suporte.",
      });
    }
    if (
      !appUser ||
      !permissions.every((permission) => hasPermission(appUser, permission))
    ) {
      return res.status(403).json({ error: "Permissão insuficiente" });
    }
    next();
  };
}

export function filterAllowedDevices<T extends { id: number }>(
  appUser: AppUser,
  devices: T[],
): T[] {
  return filterDevices(appUser, devices);
}
