import type { Request, Response, NextFunction } from "express";
import { createClient } from "@supabase/supabase-js";
import { config } from "./config.js";
import { filterAllowedDevices as filterDevices } from "./permissions.js";
import { isProvisionedAppProfile } from "./provisioning.js";
import { getEffectivePermissions } from "./permissions.js";
import { hasPermission } from "./permissions.js";
import { getSessionClaims, wasTokenRevoked } from "./session-revocation.js";
import {
  getOrganizationPlanAccess,
  type OrganizationPlanChainRow,
} from "./organization-plans.js";
import { createApiRateLimiters } from "./rate-limit.js";
import { getAccountStatus } from "./account-status.js";
import { getLiveAccessGeneration } from "./live.js";
import { isEditableRole, resolveRolePreset } from "./role-presets.js";

const supabase = createClient(config.supabaseUrl, config.supabaseServiceRoleKey);
const apiRateLimiters = createApiRateLimiters();

function respondWithUnauthenticatedRateLimit(
  req: Request,
  res: Response,
  status: number,
  message: string,
) {
  return apiRateLimiters.unauthenticated(req, res, () => {
    res.status(status).json({ error: message });
  });
}

export type AppUser = {
  id: string;
  role: AppRole;
  displayName: string | null;
  disabled: boolean;
  organizationId: string | null;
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

  const [{ data: userPermission, error: permissionError }, planChainResult] =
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
    ]);

  if (permissionError) throw permissionError;
  if (planChainResult.error) throw planChainResult.error;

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

  const inheritedPreset = !userPermission && isEditableRole(profile.role)
    ? await resolveRolePreset(supabase, organizationId, profile.role)
    : null;
  const adjustedPermissions = inheritedPreset ? inheritedPreset.permissions : [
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
    Boolean(userPermission || inheritedPreset),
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

  let sessionRevokedAt = typeof profile.session_revoked_at === "string"
    ? profile.session_revoked_at
    : null;
  if (profile.disabled && profile.blocked_until &&
      getAccountStatus(profile) === "active" &&
      (!sessionRevokedAt || Date.parse(profile.blocked_until) > Date.parse(sessionRevokedAt))) {
    sessionRevokedAt = profile.blocked_until;
  }

  return {
    id: userId,
    role: profile.role,
    displayName: profile.display_name || null,
    disabled: getAccountStatus(profile) !== "active",
    organizationId,
    deviceIds: (assignments || []).map((row) => Number(row.traccar_device_id)),
    effectivePermissions,
    playbackMaxDays,
    planCode,
    planLimits,
    planAssigned,
    accessBlockedReason,
    sessionRevokedAt,
  };
}

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  res.locals.liveAccessGeneration = getLiveAccessGeneration();
  const authorization = req.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    return respondWithUnauthenticatedRateLimit(req, res, 401, "Missing bearer token");
  }

  const token = authorization.slice("Bearer ".length);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return respondWithUnauthenticatedRateLimit(req, res, 401, "Invalid bearer token");
  }

  let appUser: AppUser | null;
  try {
    appUser = await getAppUser(data.user.id);
  } catch (error) {
    console.error("Could not load application access:", (error as Error).message);
    return respondWithUnauthenticatedRateLimit(
      req,
      res,
      503,
      "Could not verify application access",
    );
  }
  if (!appUser || appUser.disabled) {
    return respondWithUnauthenticatedRateLimit(
      req,
      res,
      403,
      "User is disabled or not provisioned",
    );
  }
  if (wasTokenRevoked(token, appUser.sessionRevokedAt)) {
    return respondWithUnauthenticatedRateLimit(
      req,
      res,
      401,
      "Session revoked; sign in again",
    );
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
      return respondWithUnauthenticatedRateLimit(
        req,
        res,
        503,
        "Could not verify application session",
      );
    }

    const { data: session, error: lookupError } = await supabase
      .from("app_sessions")
      .select("revoked_at")
      .eq("id", claims.sessionId)
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (lookupError) {
      return respondWithUnauthenticatedRateLimit(
        req,
        res,
        503,
        "Could not verify application session",
      );
    }
    if (session?.revoked_at) {
      return respondWithUnauthenticatedRateLimit(
        req,
        res,
        401,
        "Session revoked; sign in again",
      );
    }
  }

  res.locals.authUser = data.user;
  res.locals.appUser = appUser;
  return apiRateLimiters.authenticated(req)(req, res, next);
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
