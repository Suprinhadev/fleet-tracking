import express from "express";
import cors from "cors";
import helmet from "helmet";
import { z } from "zod";
import { config } from "./config.js";
import { requirePermission, requireRole, requireUser } from "./auth.js";
import { isAllowedCorsOrigin } from "./cors.js";
import { createApiRateLimiter } from "./rate-limit.js";
import { assignGeofenceToDevices, getGeofencesForUser } from "./geofences.js";
import {
  canArchiveOrganization,
  canAssignUserRole,
  canManageOrganization,
  canManageVehicleOrganizations,
  canManageUser,
  canManageAccountLifecycle,
  canViewDevice,
  filterDeviceIdsToOrganizationTree,
  filterAllowedDevices,
  getPlaybackRangeError,
  ROLE_BASE_PERMISSIONS,
} from "./permissions.js";
import {
  getOrganizationPlanAccess,
  getOrganizationSubtreeIds,
  isWithinOrganizationLimit,
  shouldEnforceOrganizationQuota,
  type OrganizationPlanChainRow,
  type OrganizationTreeRow,
} from "./organization-plans.js";
import { getOrganizationQuotaErrorMessage } from "./organization-quota-errors.js";
import { getEngineStopSafetyErrorForRole } from "./commands.js";
import { AlertStoreError } from "./alert-status.js";
import { buildOwnerAuditScope, redactAuditDetails } from "./audit.js";
import { getAccountStatus, getBlockedUntil } from "./account-status.js";
import {
  findVehicleGroupConflicts,
  uniqueVehicleGroupDeviceIds,
} from "./vehicle-groups.js";
import {
  resolveSpeedLimitKmh,
  speedLimitKmhSchema,
  withTraccarSpeedLimit,
  type TraccarDeviceWithAttributes,
} from "./speed-limits.js";
import { TraccarClient } from "./traccar/client.js";
import { connectTraccarSocket } from "./traccar/socket.js";
import { createAlertStore } from "./supabase/alerts.js";
import type { LiveMessage } from "./types.js";
import {
  addLiveClient,
  broadcastLive,
  invalidateLiveClientsForOrganizations,
  invalidateLiveClientsForUser,
  markDeviceDeleted,
  markDeviceRestored,
  removeLiveClient,
} from "./live.js";
import { createClient } from "@supabase/supabase-js";
import {
  sendNotificationWebhooks,
  type NotificationEvent,
} from "./notifications.js";
import { getNotificationDeliveryFailureUpdate } from "./notification-delivery.js";
import {
  auditQuerySchema,
  positionQuerySchema,
  reportRangeQuerySchema,
  summaryQuerySchema,
} from "./report-queries.js";
import { createOwnProfileRouter } from "./own-profile.js";
import { createTripReportsRouter } from "./trip-reports.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "1" ? 1 : false);
app.use(helmet());
app.use(express.json({ limit: "1mb" }));
app.use(
  cors({
    origin(origin, callback) {
      if (isAllowedCorsOrigin(origin, config.corsOrigins)) callback(null, true);
      else callback(new Error("Origin is not allowed"));
    },
  }),
);
app.use("/api", createApiRateLimiter());

const traccar = new TraccarClient(
  config.traccarUrl,
  config.traccarEmail,
  config.traccarPassword,
);
type TraccarGeofence = { id: number; [key: string]: unknown };
async function getVisibleGeofences(appUser: AppUser) {
  return getGeofencesForUser<TraccarGeofence>(
    appUser.role,
    appUser.deviceIds,
    (query) => traccar.get<TraccarGeofence[]>("/api/geofences", query),
  );
}
const alertStore = createAlertStore();
const supabaseAdmin = createClient(
  config.supabaseUrl,
  config.supabaseServiceRoleKey,
);
type AppUser = Parameters<typeof canViewDevice>[0];

async function filterVisibleDeviceIds(
  appUser: AppUser,
  deviceIds: number[],
): Promise<number[]> {
  const uniqueIds = [...new Set(deviceIds)]
    .filter((deviceId) => canViewDevice(appUser, deviceId));
  if (appUser.role === "developer" || uniqueIds.length === 0) return uniqueIds;

  const { data, error } = await supabaseAdmin
    .from("fleet_vehicles")
    .select("traccar_device_id, deleted_at")
    .in("traccar_device_id", uniqueIds);
  if (error) throw error;

  const deletedIds = new Set(
    (data || [])
      .filter((vehicle) => Boolean(vehicle.deleted_at))
      .map((vehicle) => Number(vehicle.traccar_device_id)),
  );
  return uniqueIds.filter((deviceId) => !deletedIds.has(deviceId));
}

async function getOrganizationDeviceIds(
  organizationId: string,
  requestedDeviceIds?: number[],
): Promise<Set<number>> {
  const { data: tree, error: treeError } = await supabaseAdmin.rpc(
    "get_organization_tree",
    { root_organization_id: organizationId },
  );
  if (treeError) throw treeError;
  const treeRows = (tree || []) as OrganizationTreeRow[];
  if (treeRows.some((row) => row.depth_limit_exceeded)) {
    throw new Error("Organization hierarchy exceeds the supported depth");
  }
  const organizationIds = getOrganizationSubtreeIds(organizationId, treeRows);
  if (requestedDeviceIds && requestedDeviceIds.length === 0) return new Set();

  let query = supabaseAdmin
    .from("fleet_vehicles")
    .select("traccar_device_id, organization_id, customer_organization_id, deleted_at")
    .or(
      `organization_id.in.(${organizationIds.join(",")}),customer_organization_id.in.(${organizationIds.join(",")})`,
    )
    .is("deleted_at", null);
  if (requestedDeviceIds) {
    query = query.in("traccar_device_id", requestedDeviceIds);
  }
  const { data, error } = await query;
  if (error) throw error;

  const allowedDeviceIds = filterDeviceIdsToOrganizationTree(
    requestedDeviceIds || (data || []).map((vehicle) => Number(vehicle.traccar_device_id)),
    (data || []) as Array<{
      traccar_device_id: number;
      organization_id: string | null;
      customer_organization_id: string | null;
      deleted_at: string | null;
    }>,
    organizationIds,
  );
  return new Set(allowedDeviceIds);
}

async function setTraccarDeviceSpeedLimit(
  deviceId: number,
  speedLimitKmh: number | null,
): Promise<void> {
  const device = await traccar.get<
    TraccarDeviceWithAttributes & { id: number; [key: string]: unknown }
  >(`/api/devices/${deviceId}`);
  await traccar.put(
    `/api/devices/${deviceId}`,
    withTraccarSpeedLimit(device, speedLimitKmh),
  );
}

async function syncGroupSpeedLimit(
  deviceIds: number[],
  groupSpeedLimitKmh: number | null,
): Promise<void> {
  const uniqueDeviceIds = [...new Set(deviceIds)];
  if (!uniqueDeviceIds.length) return;

  const { data: vehicles, error } = await supabaseAdmin
    .from("fleet_vehicles")
    .select("traccar_device_id, speed_limit_kmh")
    .in("traccar_device_id", uniqueDeviceIds);
  if (error) throw error;

  const speedLimitByDeviceId = new Map(
    (vehicles || []).map((vehicle) => [
      Number(vehicle.traccar_device_id),
      vehicle.speed_limit_kmh as number | null,
    ]),
  );
  for (const id of uniqueDeviceIds) {
    await setTraccarDeviceSpeedLimit(
      id,
      resolveSpeedLimitKmh(speedLimitByDeviceId.get(id), groupSpeedLimitKmh),
    );
  }
}

async function getGroupSpeedLimitForDevice(deviceId: number): Promise<number | null> {
  const { data: membership, error: membershipError } = await supabaseAdmin
    .from("vehicle_group_members")
    .select("group_id")
    .eq("traccar_device_id", deviceId)
    .maybeSingle();
  if (membershipError) throw membershipError;
  if (!membership) return null;

  const { data: group, error: groupError } = await supabaseAdmin
    .from("vehicle_groups")
    .select("speed_limit_kmh")
    .eq("id", membership.group_id)
    .maybeSingle();
  if (groupError) throw groupError;
  return (group?.speed_limit_kmh as number | null | undefined) ?? null;
}

async function getTargetUserProfile(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("app_profiles")
    .select("organization_id, role, disabled, blocked_until, deleted_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function revokeUserSessions(
  userId: string,
  profileUpdates: Record<string, unknown> = {},
) {
  const revokedAt = new Date().toISOString();
  const { error: profileError } = await supabaseAdmin
    .from("app_profiles")
    .update({ ...profileUpdates, session_revoked_at: revokedAt })
    .eq("user_id", userId);
  if (profileError) throw profileError;

  invalidateLiveClientsForUser(userId, true);

  const { error: sessionsError } = await supabaseAdmin
    .from("app_sessions")
    .update({ revoked_at: revokedAt })
    .eq("user_id", userId)
    .is("revoked_at", null);
  if (sessionsError) throw sessionsError;

  return revokedAt;
}

async function getDeletedDeviceIds(): Promise<number[]> {
  const { data, error } = await supabaseAdmin
    .from("fleet_vehicles")
    .select("traccar_device_id, deleted_at")
  if (error) throw error;
  return (data || [])
    .filter((vehicle) => Boolean(vehicle.deleted_at))
    .map((vehicle) => Number(vehicle.traccar_device_id))
    .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0);
}

async function canViewActiveDevice(appUser: AppUser, deviceId: number) {
  if (!canViewDevice(appUser, deviceId)) return false;
  const visibleDeviceIds = await filterVisibleDeviceIds(appUser, [deviceId]);
  return visibleDeviceIds.includes(deviceId);
}

const reportCache = new Map<string, { expiresAt: number; value: unknown }>();
const notificationDeliveryBatchSize = 25;
const notificationDeliveryLeaseMs = 30_000;
let notificationDeliveryWorkerRunning = false;

function getCachedReport(key: string) {
  const cached = reportCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (cached) reportCache.delete(key);
  return undefined;
}

function setCachedReport(key: string, value: unknown) {
  reportCache.set(key, { expiresAt: Date.now() + 15_000, value });
  if (reportCache.size > 100) {
    const oldest = reportCache.keys().next().value;
    if (oldest) reportCache.delete(oldest);
  }
}

function reportCacheKey(path: string, params: Record<string, unknown>) {
  return `${path}:${JSON.stringify(params)}`;
}

async function createNotifications(events: NotificationEvent[]) {
  if (!events.length) return;
  const uniqueEvents = Array.from(
    new Map(events.map((event) => [event.id, event])).values(),
  );
  const rows = uniqueEvents.map((event) => ({
    event_id: event.id,
    device_id: event.deviceId,
    type: event.type,
    title: event.type === "deviceOnline"
      ? "Dispositivo conectado"
      : event.type === "deviceOffline"
        ? "Dispositivo desconectado"
        : "Novo alerta",
    message: `Evento ${event.type} recebido para o veículo ${event.deviceId}.`,
    status: "unread",
    event_time: event.eventTime,
  }));
  const { error } = await supabaseAdmin
    .from("notifications")
    .upsert(rows, { onConflict: "event_id", ignoreDuplicates: true });
  if (error) throw error;

  const channels: Array<"email" | "whatsapp"> = [];
  if (config.notificationEmailWebhookUrl) channels.push("email");
  if (config.notificationWhatsAppWebhookUrl) channels.push("whatsapp");
  if (!channels.length) return;

  const deliveries = uniqueEvents.flatMap((event) =>
    channels.map((channel) => ({ event_id: event.id, channel })),
  );
  const { error: deliveryError } = await supabaseAdmin
    .from("notification_deliveries")
    .upsert(deliveries, {
      onConflict: "event_id,channel",
      ignoreDuplicates: true,
    });
  if (deliveryError) throw deliveryError;

  void processNotificationDeliveries();
}

async function updateDeliveryJob(
  jobId: number,
  update: Record<string, unknown>,
) {
  const { data, error } = await supabaseAdmin
    .from("notification_deliveries")
    .update(update)
    .eq("id", jobId)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Notification delivery lease was lost");
}

async function processNotificationDeliveries() {
  if (notificationDeliveryWorkerRunning) return;
  notificationDeliveryWorkerRunning = true;

  try {
    const now = new Date();
    const nowIso = now.toISOString();
    const { error: recoveryError } = await supabaseAdmin
      .from("notification_deliveries")
      .update({
        status: "pending",
        lease_expires_at: null,
        updated_at: nowIso,
      })
      .eq("status", "processing")
      .lte("lease_expires_at", nowIso);
    if (recoveryError) throw recoveryError;

    const { data: jobs, error: jobsError } = await supabaseAdmin
      .from("notification_deliveries")
      .select("id, event_id, channel, attempts")
      .eq("status", "pending")
      .lte("next_attempt_at", nowIso)
      .order("next_attempt_at", { ascending: true })
      .limit(notificationDeliveryBatchSize);
    if (jobsError) throw jobsError;
    if (!jobs?.length) return;

    const eventIds = Array.from(new Set(jobs.map((job) => Number(job.event_id))));
    const { data: notificationRows, error: notificationsError } = await supabaseAdmin
      .from("notifications")
      .select("event_id, type, device_id, event_time")
      .in("event_id", eventIds);
    if (notificationsError) throw notificationsError;

    const eventsById = new Map<number, NotificationEvent>(
      (notificationRows || []).map((row) => [
        Number(row.event_id),
        {
          id: Number(row.event_id),
          type: row.type,
          deviceId: Number(row.device_id),
          eventTime: row.event_time,
        },
      ]),
    );

    for (const job of jobs) {
      const claimTime = new Date();
      const attempts = Number(job.attempts) + 1;
      const { data: claimed, error: claimError } = await supabaseAdmin
        .from("notification_deliveries")
        .update({
          status: "processing",
          attempts,
          last_attempt_at: claimTime.toISOString(),
          lease_expires_at: new Date(
            claimTime.getTime() + notificationDeliveryLeaseMs,
          ).toISOString(),
          updated_at: claimTime.toISOString(),
        })
        .eq("id", Number(job.id))
        .eq("status", "pending")
        .lte("next_attempt_at", claimTime.toISOString())
        .select("id, event_id, channel")
        .maybeSingle();
      if (claimError) throw claimError;
      if (!claimed) continue;

      const jobId = Number(claimed.id);
      const eventId = Number(claimed.event_id);
      const channel = claimed.channel;
      const event = eventsById.get(eventId);
      if (!event) {
        await updateDeliveryJob(jobId, {
          status: "failed",
          last_error: "notification_source_missing",
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
        });
        console.error(
          `Notification delivery failed permanently (${channel}, event ${eventId}): source missing`,
        );
        continue;
      }

      if (channel !== "email" && channel !== "whatsapp") {
        await updateDeliveryJob(jobId, {
          status: "failed",
          last_error: "unsupported_channel",
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
        });
        console.error(
          `Notification delivery failed permanently (event ${eventId}): unsupported channel`,
        );
        continue;
      }

      const webhookUrl = channel === "email"
        ? config.notificationEmailWebhookUrl
        : config.notificationWhatsAppWebhookUrl;
      if (!webhookUrl) {
        await updateDeliveryJob(jobId, {
          status: "failed",
          last_error: "webhook_not_configured",
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
        });
        console.error(
          `Notification delivery failed permanently (${channel}, event ${eventId}): webhook not configured`,
        );
        continue;
      }

      const failures = await sendNotificationWebhooks([event], {
        emailUrl: channel === "email" ? webhookUrl : "",
        whatsappUrl: channel === "whatsapp" ? webhookUrl : "",
      });
      const failure = failures[0];
      if (failure) {
        const errorMessage = failure.status
          ? `${failure.reason}:http_${failure.status}`
          : failure.reason;
        const failedAt = new Date();
        const update = getNotificationDeliveryFailureUpdate(
          attempts,
          failedAt,
          errorMessage,
        );
        await updateDeliveryJob(jobId, update);
        const outcome = update.status === "failed" ? "failed permanently" : "will retry";
        console.error(
          `Notification delivery ${outcome} (${channel}, event ${eventId}, attempt ${attempts}): ${errorMessage}`,
        );
        continue;
      }

      const deliveredAt = new Date().toISOString();
      await updateDeliveryJob(jobId, {
        status: "delivered",
        delivered_at: deliveredAt,
        lease_expires_at: null,
        last_error: null,
        updated_at: deliveredAt,
      });
    }
  } catch (error) {
    console.error("Notification delivery worker failed:", (error as Error).message);
  } finally {
    notificationDeliveryWorkerRunning = false;
  }
}

async function auditAction(
  action: string,
  entityType: string,
  entityId: string | number | null,
  userId: string,
  details: Record<string, unknown> = {},
) {
  const { data: actorProfile, error: profileError } = await supabaseAdmin
    .from("app_profiles")
    .select("organization_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (profileError) {
    console.error("Audit actor organization lookup failed:", profileError.message);
  }

  const { error } = await supabaseAdmin
    .from("action_audit")
    .insert({
      action,
      entity_type: entityType,
      entity_id: entityId === null ? null : String(entityId),
      user_id: userId,
      organization_id: actorProfile?.organization_id || null,
      details,
    });
  if (error) console.error("Audit write failed:", error.message);
}

async function getOrganizationPlanChainData(organizationId: string) {
  const { data, error } = await supabaseAdmin.rpc(
    "get_organization_plan_chain",
    { target_organization_id: organizationId },
  );
  if (error) throw error;
  const rows = (data || []) as OrganizationPlanChainRow[];
  return { rows, access: getOrganizationPlanAccess(rows) };
}

async function getOrganizationPlanChain(organizationId: string) {
  const result = await getOrganizationPlanChainData(organizationId);
  return result.access;
}

async function checkOrganizationQuota(
  organizationId: string,
  limitName: "organizations" | "users" | "vehicles",
  requestedCount = 1,
  excludedDeviceId?: number,
): Promise<string | null> {
  const chainResult = await getOrganizationPlanChainData(organizationId);
  if (!chainResult.access.planAssigned) {
    return chainResult.access.blockedReason === "suspended"
      ? "Organização suspensa. Contacte o suporte."
      : "Organização sem plano. Contacte o suporte.";
  }
  const root = chainResult.rows[chainResult.rows.length - 1];
  if (!root) return "Hierarquia da organização inválida. Contacte o suporte.";

  const { data: treeData, error: treeError } = await supabaseAdmin.rpc(
    "get_organization_tree",
    { root_organization_id: root.organization_id },
  );
  if (treeError) throw treeError;
  const tree = (treeData || []) as OrganizationTreeRow[];
  if (tree.some((row) => row.depth_limit_exceeded)) {
    return "Hierarquia da organização excede o limite suportado.";
  }
  const allTreeIds = getOrganizationSubtreeIds(root.organization_id, tree);
  let users: Array<{ user_id: string; organization_id: string | null }> = [];
  let vehicles: Array<{
    traccar_device_id: number;
    organization_id: string | null;
    customer_organization_id: string | null;
  }> = [];

  if (limitName === "users") {
    const { data, error } = await supabaseAdmin
      .from("app_profiles")
      .select("user_id, organization_id")
      .in("organization_id", allTreeIds);
    if (error) throw error;
    users = data || [];
  } else if (limitName === "vehicles") {
    const ids = allTreeIds.join(",");
    const { data, error } = await supabaseAdmin
      .from("fleet_vehicles")
      .select("traccar_device_id, organization_id, customer_organization_id")
      .or(`organization_id.in.(${ids}),customer_organization_id.in.(${ids})`);
    if (error) throw error;
    vehicles = data || [];
  }

  for (const ancestor of chainResult.rows) {
    const ancestorIds = new Set(
      getOrganizationSubtreeIds(ancestor.organization_id, tree),
    );
    let currentCount = 0;
    if (limitName === "organizations") {
      currentCount = ancestorIds.size - 1;
    } else if (limitName === "users") {
      currentCount = users.filter((user) =>
        user.organization_id && ancestorIds.has(user.organization_id),
      ).length;
    } else {
      const countedDevices = new Set<number>();
      for (const vehicle of vehicles) {
        if (
          (vehicle.organization_id && ancestorIds.has(vehicle.organization_id)) ||
          (vehicle.customer_organization_id && ancestorIds.has(vehicle.customer_organization_id))
        ) {
          countedDevices.add(Number(vehicle.traccar_device_id));
        }
      }
      if (excludedDeviceId !== undefined) countedDevices.delete(excludedDeviceId);
      currentCount = countedDevices.size;
    }

    const limit = ancestor.limits &&
      typeof ancestor.limits === "object" &&
      !Array.isArray(ancestor.limits)
      ? Reflect.get(ancestor.limits, limitName)
      : undefined;
    if (!isWithinOrganizationLimit(currentCount, requestedCount, limit)) {
      return `Limite de ${limitName} atingido pelo plano ${ancestor.plan_code || "da organização"}.`;
    }
  }
  return null;
}

async function invalidateOrganizationTree(
  organizationId: string,
  accessRevoked: boolean,
) {
  const { data, error } = await supabaseAdmin.rpc("get_organization_tree", {
    root_organization_id: organizationId,
  });
  if (error) throw error;
  const ids = ((data || []) as OrganizationTreeRow[])
    .map((organization) => organization.organization_id);
  invalidateLiveClientsForOrganizations(ids, accessRevoked);
}


app.get("/health", async (_req, res) => {
  const [traccarResult, databaseResult] = await Promise.allSettled([
    traccar.get("/api/server"),
    supabaseAdmin.from("app_profiles").select("user_id").limit(1),
  ]);
  const traccarStatus = traccarResult.status === "fulfilled" ? "ok" : "failed";
  const databaseStatus = databaseResult.status === "fulfilled" &&
      !databaseResult.value.error
    ? "ok"
    : "failed";
  const healthy = traccarStatus === "ok" && databaseStatus === "ok";

  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    checks: {
      traccar: traccarStatus,
      database: databaseStatus,
    },
  });
});

app.get(
  "/api/plans",
  requireUser,
  requireRole("developer"),
  requirePermission("platform.manage_plans"),
  async (_req, res) => {
    try {
      const { data, error } = await supabaseAdmin
        .from("plans")
        .select("*")
        .order("code", { ascending: true });
      if (error) throw error;
      res.json(data || []);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/plans/:planId",
  requireUser,
  requireRole("developer"),
  requirePermission("platform.manage_plans"),
  async (req, res) => {
    const parsedId = z.string().uuid().safeParse(req.params.planId);
    const body = z.object({
      name: z.string().trim().min(2).max(150).optional(),
      status: z.enum(["active", "inactive"]).optional(),
      modules: z.array(z.string().min(1)).optional(),
      limits: z.record(z.string(), z.unknown()).optional(),
    }).safeParse(req.body);
    if (!parsedId.success || !body.success) {
      return res.status(400).json({ error: "Dados do plano inválidos" });
    }
    try {
      const update: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (body.data.name !== undefined) update.name = body.data.name;
      if (body.data.status !== undefined) update.status = body.data.status;
      if (body.data.modules !== undefined) update.modules = body.data.modules;
      if (body.data.limits !== undefined) update.limits = body.data.limits;
      const { data, error } = await supabaseAdmin
        .from("plans")
        .update(update)
        .eq("id", parsedId.data)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: "Plano não encontrado" });
      await auditAction(
        "plan_updated",
        "plan",
        parsedId.data,
        res.locals.authUser.id,
        body.data,
      );
      res.json(data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/organizations/:organizationId/plan",
  requireUser,
  requireRole("developer"),
  requirePermission("platform.manage_plans"),
  async (req, res) => {
    const organizationId = z.string().uuid().safeParse(req.params.organizationId);
    const body = z.object({ planId: z.string().uuid() }).safeParse(req.body);
    if (!organizationId.success || !body.success) {
      return res.status(400).json({ error: "Dados do plano inválidos" });
    }
    try {
      const { data, error } = await supabaseAdmin.rpc(
        "assign_organization_plan",
        {
          target_organization_id: organizationId.data,
          target_plan_id: body.data.planId,
          changed_by_user_id: res.locals.authUser.id,
        },
      );
      if (error) throw error;
      await invalidateOrganizationTree(organizationId.data, false);
      res.json(Array.isArray(data) ? data[0] : data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/access/users/:userId/permissions",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const userId = z.string().uuid().safeParse(req.params.userId);
    const body = z.object({
      preset: z.enum(["consulta", "operacional", "completo"]).nullable().optional(),
      permissions: z.array(z.string().min(1)).optional(),
      sensitivePermissions: z.array(z.string().min(1)).optional(),
      playbackMaxDays: z.number().int().min(0).max(365).optional(),
    }).safeParse(req.body);
    if (!userId.success || !body.success) {
      return res.status(400).json({ error: "Dados de permissões inválidos" });
    }

    const appUser = res.locals.appUser;
    if (appUser.role === "owner") {
      const targetProfile = await getTargetUserProfile(userId.data);
      if (!targetProfile || !canManageUser(appUser, {
        role: targetProfile.role,
        organizationId: targetProfile.organization_id,
      })) {
        return res.status(403).json({ error: "Acesso negado ao utilizador" });
      }
    }

    try {
      let permissions = body.data.permissions;
      let playbackMaxDays = body.data.playbackMaxDays;
      if (body.data.preset) {
        const { data: preset } = await supabaseAdmin
          .from("permission_presets")
          .select("permissions, playback_max_days")
          .eq("code", body.data.preset)
          .maybeSingle();
        permissions = Array.isArray(preset?.permissions)
          ? preset.permissions.filter((item): item is string => typeof item === "string")
          : permissions;
        playbackMaxDays = playbackMaxDays ??
          (typeof preset?.playback_max_days === "number"
            ? preset.playback_max_days
            : 0);
      }

      const update = {
        preset: body.data.preset || null,
        permissions: permissions || [],
        sensitive_permissions: body.data.sensitivePermissions || [],
        playback_max_days: playbackMaxDays || 0,
        updated_by: res.locals.authUser.id,
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await supabaseAdmin
        .from("user_permissions")
        .upsert({ user_id: userId.data, ...update }, { onConflict: "user_id" })
        .select("*")
        .single();
      if (error) throw error;
      await auditAction(
        "user_permissions_updated",
        "user",
        userId.data,
        res.locals.authUser.id,
        body.data,
      );
      invalidateLiveClientsForUser(userId.data, false);
      res.json(data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.get(
  "/api/organizations",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (_req, res) => {
    try {
      const appUser = res.locals.appUser;
      let query = supabaseAdmin
        .from("organizations")
        .select("*")
        .order("created_at", { ascending: true });

      if (appUser.role === "owner") {
        if (!appUser.organizationIds.length) return res.json([]);
        query = query.in("id", appUser.organizationIds);
      }

      const { data, error } = await query;
      if (error) throw error;
      const organizations = data || [];
      if (!organizations.length) return res.json([]);
      const organizationIds = organizations.map((organization) => organization.id);
      const { data: assignments, error: assignmentsError } = await supabaseAdmin
        .from("organization_plans")
        .select("organization_id, plan_id")
        .in("organization_id", organizationIds);
      if (assignmentsError) throw assignmentsError;
      const planIds = [...new Set((assignments || []).map((assignment) => assignment.plan_id))];
      const { data: plans, error: plansError } = planIds.length
        ? await supabaseAdmin
            .from("plans")
            .select("id, code")
            .in("id", planIds)
        : { data: [], error: null };
      if (plansError) throw plansError;
      const planById = new Map((plans || []).map((plan) => [plan.id, plan.code]));
      const assignmentByOrganization = new Map(
        (assignments || []).map((assignment) => [
          assignment.organization_id,
          assignment.plan_id,
        ]),
      );
      res.json(organizations.map((organization) => {
        const planId = assignmentByOrganization.get(organization.id) || null;
        return {
          ...organization,
          planId,
          planCode: planId ? planById.get(planId) || null : null,
        };
      }));
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/organizations",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const body = z.object({
      name: z.string().trim().min(2).max(150),
      kind: z.enum(["platform", "owner", "customer", "individual"]),
      parentId: z.string().uuid().optional(),
      planId: z.string().uuid().optional(),
      contactName: z.string().trim().max(150).optional(),
      email: z.string().email().optional(),
      phone: z.string().trim().max(50).optional(),
      nuit: z.string().trim().max(50).optional(),
      logoUrl: z.string().url().optional().or(z.literal("")),
      status: z.enum(["active", "suspended"]).default("active"),
    }).safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const appUser = res.locals.appUser;
    try {
      const isOwner = appUser.role === "owner";
      if (isOwner && body.data.planId) {
        return res.status(403).json({ error: "Só Developer pode escolher o plano" });
      }
      const parentId = isOwner
        ? appUser.organizationId
        : body.data.parentId || null;
      if (isOwner && !parentId) {
        return res.status(403).json({ error: "A organização-mãe não está configurada" });
      }

      let planId = body.data.planId || null;
      let planCode: string | null = null;
      let planInherited = false;
      if (isOwner && parentId) {
        const parentAccess = await getOrganizationPlanChain(parentId);
        if (!parentAccess.planAssigned) {
          return res.status(403).json({
            error: "Organização sem plano. Contacte o suporte.",
          });
        }
        const { data: parentPlan, error: parentPlanError } = await supabaseAdmin
          .from("organization_plans")
          .select("plan_id")
          .eq("organization_id", parentId)
          .maybeSingle();
        if (parentPlanError) throw parentPlanError;
        if (!parentPlan?.plan_id) {
          return res.status(403).json({
            error: "Organização sem plano. Contacte o suporte.",
          });
        }
        planId = parentPlan.plan_id;
        planCode = parentAccess.planCode;
        planInherited = true;
      } else if (appUser.role === "developer") {
        if (!planId) {
          return res.status(400).json({ error: "Developer deve escolher um plano" });
        }
        const { data: selectedPlan, error: selectedPlanError } = await supabaseAdmin
          .from("plans")
          .select("code")
          .eq("id", planId)
          .eq("status", "active")
          .maybeSingle();
        if (selectedPlanError) throw selectedPlanError;
        if (!selectedPlan) {
          return res.status(400).json({ error: "Plano activo não encontrado" });
        }
        planCode = selectedPlan.code;
      }

      if (!planId) {
        return res.status(400).json({ error: "A organização deve ter um plano" });
      }
      if (isOwner && parentId) {
        const quotaError = await checkOrganizationQuota(
          parentId,
          "organizations",
        );
        if (quotaError) return res.status(403).json({ error: quotaError });
      }

      const { data, error } = await supabaseAdmin.rpc(
        "create_organization_with_plan_and_quota",
        {
          organization_name: body.data.name,
          organization_kind: body.data.kind,
          parent_organization_id: parentId,
          contact_name: body.data.contactName || null,
          contact_email: body.data.email || null,
          contact_phone: body.data.phone || null,
          organization_nuit: body.data.nuit || null,
          organization_logo_url: body.data.logoUrl || null,
          organization_status: body.data.status,
          target_plan_id: planId,
          created_by_user_id: res.locals.authUser.id,
          plan_inherited: planInherited,
          enforce_owner_quota: shouldEnforceOrganizationQuota(appUser.role),
        },
      );
      if (error) throw error;
      const organization = Array.isArray(data) ? data[0] : data;
      res.status(201).json({ ...organization, planId, planCode });
    } catch (error) {
      const quotaMessage = getOrganizationQuotaErrorMessage(error);
      if (quotaMessage) return res.status(403).json({ error: quotaMessage });
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/organizations/:organizationId",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedId = z.string().uuid().safeParse(req.params.organizationId);
    const body = z.object({
      name: z.string().trim().min(2).max(150).optional(),
      kind: z.enum(["platform", "owner", "customer", "individual"]).optional(),
      parentId: z.string().uuid().nullable().optional(),
      contactName: z.string().trim().max(150).nullable().optional(),
      email: z.string().email().nullable().optional(),
      phone: z.string().trim().max(50).nullable().optional(),
      nuit: z.string().trim().max(50).nullable().optional(),
      logoUrl: z.string().url().nullable().optional(),
      status: z.enum(["active", "suspended"]).optional(),
    }).safeParse(req.body);
    if (!parsedId.success || !body.success) {
      return res.status(400).json({ error: "Dados da organização inválidos" });
    }

    const appUser = res.locals.appUser;
    if (!canManageOrganization(appUser, parsedId.data)) {
      return res.status(403).json({ error: "Acesso negado à organização" });
    }
    if (body.data.parentId !== undefined) {
      if (appUser.role !== "developer") {
        return res.status(403).json({ error: "Só Developer pode alterar a hierarquia" });
      }
      if (body.data.parentId === parsedId.data) {
        return res.status(400).json({ error: "Uma organização não pode ser a sua própria mãe" });
      }
      if (body.data.parentId) {
        const parentAccess = await getOrganizationPlanChain(body.data.parentId);
        if (!parentAccess.planAssigned) {
          return res.status(403).json({ error: "A organização-mãe não tem um plano ativo" });
        }
        const { data: parentTree, error: treeError } = await supabaseAdmin.rpc(
          "get_organization_tree",
          { root_organization_id: body.data.parentId },
        );
        if (treeError) throw treeError;
        if ((parentTree || []).some(
          (organization: { organization_id: string }) =>
            organization.organization_id === parsedId.data,
        )) {
          return res.status(409).json({ error: "A alteração criaria um ciclo na hierarquia" });
        }
      }
    }

    const update: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.data.name !== undefined) update.name = body.data.name;
    if (body.data.kind !== undefined) update.kind = body.data.kind;
    if (body.data.parentId !== undefined) update.parent_id = body.data.parentId;
    if (body.data.contactName !== undefined) update.contact_name = body.data.contactName;
    if (body.data.email !== undefined) update.email = body.data.email;
    if (body.data.phone !== undefined) update.phone = body.data.phone;
    if (body.data.nuit !== undefined) update.nuit = body.data.nuit;
    if (body.data.logoUrl !== undefined) update.logo_url = body.data.logoUrl;
    if (body.data.status !== undefined) update.status = body.data.status;

    try {
      if (body.data.status === "active") {
        const { data: currentOrganization, error: currentOrganizationError } =
          await supabaseAdmin
            .from("organizations")
            .select("archived_at")
            .eq("id", parsedId.data)
            .maybeSingle();
        if (currentOrganizationError) throw currentOrganizationError;
        if (currentOrganization?.archived_at) {
          return res.status(409).json({
            error: "Restaure a organização antes de a reactivar",
          });
        }
      }

      const { data, error } = await supabaseAdmin
        .from("organizations")
        .update(update)
        .eq("id", parsedId.data)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: "Organização não encontrada" });
      await auditAction(
        "organization_updated",
        "organization",
        parsedId.data,
        res.locals.authUser.id,
        body.data,
      );
      if (body.data.status !== undefined || body.data.parentId !== undefined) {
        await invalidateOrganizationTree(
          parsedId.data,
          body.data.status === "suspended",
        );
      }
      res.json(data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/organizations/:organizationId/archive",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedId = z.string().uuid().safeParse(req.params.organizationId);
    if (!parsedId.success) {
      return res.status(400).json({ error: "Organização inválida" });
    }
    if (!canArchiveOrganization(res.locals.appUser, parsedId.data)) {
      return res.status(403).json({
        error: "Acesso negado para arquivar esta organização",
      });
    }

    try {
      const { data: currentOrganization, error: currentError } = await supabaseAdmin
        .from("organizations")
        .select("status, archived_at")
        .eq("id", parsedId.data)
        .maybeSingle();
      if (currentError) throw currentError;
      if (!currentOrganization) {
        return res.status(404).json({ error: "Organização não encontrada" });
      }
      if (currentOrganization.archived_at) {
        return res.status(409).json({ error: "A organização já está arquivada" });
      }
      if (
        currentOrganization.status !== "active" &&
        currentOrganization.status !== "suspended"
      ) {
        return res.status(409).json({ error: "Estado da organização inválido" });
      }

      const archivedAt = new Date().toISOString();
      const { data, error } = await supabaseAdmin
        .from("organizations")
        .update({
          status: "suspended",
          status_before_archive: currentOrganization.status,
          archived_at: archivedAt,
          archived_by: res.locals.authUser.id,
          updated_at: archivedAt,
        })
        .eq("id", parsedId.data)
        .eq("status", currentOrganization.status)
        .is("archived_at", null)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return res.status(409).json({ error: "A organização já foi alterada" });
      }

      await Promise.all([
        auditAction(
          "organization_archived",
          "organization",
          parsedId.data,
          res.locals.authUser.id,
          { archivedAt, previousStatus: currentOrganization.status },
        ),
        invalidateOrganizationTree(parsedId.data, true),
      ]);
      res.json(data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/organizations/:organizationId/restore",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedId = z.string().uuid().safeParse(req.params.organizationId);
    if (!parsedId.success) {
      return res.status(400).json({ error: "Organização inválida" });
    }
    if (!canManageOrganization(res.locals.appUser, parsedId.data)) {
      return res.status(403).json({ error: "Acesso negado à organização" });
    }

    try {
      const { data: currentOrganization, error: currentError } = await supabaseAdmin
        .from("organizations")
        .select("archived_at, status_before_archive")
        .eq("id", parsedId.data)
        .maybeSingle();
      if (currentError) throw currentError;
      if (!currentOrganization) {
        return res.status(404).json({ error: "Organização não encontrada" });
      }
      if (!currentOrganization.archived_at) {
        return res.status(409).json({ error: "A organização não está arquivada" });
      }
      if (
        currentOrganization.status_before_archive !== "active" &&
        currentOrganization.status_before_archive !== "suspended"
      ) {
        return res.status(409).json({
          error: "Não foi possível determinar o estado anterior da organização",
        });
      }

      const restoredAt = new Date().toISOString();
      const restoredStatus = currentOrganization.status_before_archive;
      const { data, error } = await supabaseAdmin
        .from("organizations")
        .update({
          status: restoredStatus,
          status_before_archive: null,
          archived_at: null,
          archived_by: null,
          updated_at: restoredAt,
        })
        .eq("id", parsedId.data)
        .not("archived_at", "is", null)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return res.status(409).json({ error: "A organização já foi alterada" });
      }

      await Promise.all([
        auditAction(
          "organization_restored",
          "organization",
          parsedId.data,
          res.locals.authUser.id,
          { restoredAt, restoredStatus },
        ),
        invalidateOrganizationTree(
          parsedId.data,
          restoredStatus === "suspended",
        ),
      ]);
      res.json(data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.get(
  "/api/groups",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.view"),
  async (req, res) => {
    const appUser = res.locals.appUser;
    try {
      let query = supabaseAdmin
        .from("vehicle_groups")
        .select("*, vehicle_group_members(traccar_device_id)")
        .order("name", { ascending: true });
      if (appUser.role === "owner") {
        if (!appUser.organizationIds.length) return res.json([]);
        query = query.in("organization_id", appUser.organizationIds);
      }
      const organizationId = typeof req.query.organizationId === "string"
        ? req.query.organizationId
        : null;
      if (organizationId) {
        if (!canManageOrganization(appUser, organizationId)) {
          return res.status(403).json({ error: "Acesso negado à organização" });
        }
        query = query.eq("organization_id", organizationId);
      }
      const { data, error } = await query;
      if (error) throw error;
      const groups: Array<{
        [key: string]: unknown;
        vehicle_group_members?: Array<{ traccar_device_id: number }>;
      }> = data || [];
      const visibleDeviceIds = new Set(await filterVisibleDeviceIds(
        appUser,
        groups.flatMap((group) =>
          group.vehicle_group_members?.map((member) => Number(member.traccar_device_id)) || [],
        ),
      ));
      res.json(groups.map((group) => ({
        ...group,
        vehicle_group_members: group.vehicle_group_members?.filter((member) =>
          visibleDeviceIds.has(Number(member.traccar_device_id)),
        ) || [],
      })));
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/groups",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.create"),
  async (req, res) => {
    const body = z.object({
      organizationId: z.string().uuid(),
      name: z.string().trim().min(2).max(100),
      description: z.string().trim().max(500).optional(),
      deviceIds: z.array(z.number().int().positive()).default([]),
      speedLimitKmh: speedLimitKmhSchema.optional(),
    }).safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const appUser = res.locals.appUser;
    if (!canManageOrganization(appUser, body.data.organizationId)) {
      return res.status(403).json({ error: "Acesso negado à organização" });
    }
    const allowedDeviceIds = await getOrganizationDeviceIds(
      body.data.organizationId,
      body.data.deviceIds,
    );
    if (body.data.deviceIds.some((deviceId) => !allowedDeviceIds.has(deviceId))) {
      return res.status(403).json({ error: "Um ou mais veículos não pertencem à organização" });
    }
    const uniqueDeviceIds = uniqueVehicleGroupDeviceIds(body.data.deviceIds);
    if (uniqueDeviceIds.length) {
      const { data: existingMembers, error: existingMembersError } = await supabaseAdmin
        .from("vehicle_group_members")
        .select("traccar_device_id")
        .in("traccar_device_id", uniqueDeviceIds);
      if (existingMembersError) throw existingMembersError;
      if (findVehicleGroupConflicts(uniqueDeviceIds, existingMembers || []).length) {
        return res.status(409).json({
          error: "Um ou mais veículos já pertencem a outro grupo",
        });
      }
    }

    try {
      const { data: group, error } = await supabaseAdmin
        .from("vehicle_groups")
        .insert({
          organization_id: body.data.organizationId,
          name: body.data.name,
          description: body.data.description || null,
          speed_limit_kmh: body.data.speedLimitKmh ?? null,
        })
        .select("*")
        .single();
      if (error) throw error;

      if (uniqueDeviceIds.length) {
        const { error: memberError } = await supabaseAdmin
          .from("vehicle_group_members")
          .insert(uniqueDeviceIds.map((deviceId) => ({
            organization_id: body.data.organizationId,
            group_id: group.id,
            traccar_device_id: deviceId,
          })));
        if (memberError) throw memberError;
      }

      await auditAction(
        "vehicle_group_created",
        "group",
        group.id,
        res.locals.authUser.id,
        {
          organizationId: body.data.organizationId,
          deviceIds: body.data.deviceIds,
          speedLimitKmh: body.data.speedLimitKmh ?? null,
        },
      );
      await syncGroupSpeedLimit(
        uniqueDeviceIds,
        body.data.speedLimitKmh ?? null,
      );
      res.status(201).json(group);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/groups/:groupId",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.edit"),
  async (req, res) => {
    const groupId = z.string().uuid().safeParse(req.params.groupId);
    const body = z.object({
      name: z.string().trim().min(2).max(100).optional(),
      description: z.string().trim().max(500).nullable().optional(),
      speedLimitKmh: speedLimitKmhSchema.optional(),
    }).safeParse(req.body);
    if (!groupId.success || !body.success) {
      return res.status(400).json({ error: "Dados do grupo inválidos" });
    }

    try {
      const { data: existing, error: existingError } = await supabaseAdmin
        .from("vehicle_groups")
        .select("organization_id, speed_limit_kmh")
        .eq("id", groupId.data)
        .maybeSingle();
      if (existingError) throw existingError;
      if (!existing) return res.status(404).json({ error: "Grupo não encontrado" });
      if (!canManageOrganization(res.locals.appUser, String(existing.organization_id))) {
        return res.status(403).json({ error: "Acesso negado ao grupo" });
      }

      let memberDeviceIds: number[] = [];
      if (body.data.speedLimitKmh !== undefined) {
        const { data: members, error: membersError } = await supabaseAdmin
          .from("vehicle_group_members")
          .select("traccar_device_id")
          .eq("group_id", groupId.data);
        if (membersError) throw membersError;
        memberDeviceIds = (members || []).map((member) =>
          Number(member.traccar_device_id),
        );
      }
      const update: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (body.data.name !== undefined) update.name = body.data.name;
      if (body.data.description !== undefined) update.description = body.data.description;
      if (body.data.speedLimitKmh !== undefined) {
        update.speed_limit_kmh = body.data.speedLimitKmh;
      }

      const { data, error } = await supabaseAdmin
        .from("vehicle_groups")
        .update(update)
        .eq("id", groupId.data)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      await auditAction(
        body.data.speedLimitKmh !== undefined
          ? "vehicle_group_speed_limit_updated"
          : "vehicle_group_updated",
        "group",
        groupId.data,
        res.locals.authUser.id,
        body.data.speedLimitKmh !== undefined
          ? {
              previousLimitKmh: existing.speed_limit_kmh ?? null,
              speedLimitKmh: body.data.speedLimitKmh,
            }
          : body.data,
      );
      if (body.data.speedLimitKmh !== undefined) {
        await syncGroupSpeedLimit(memberDeviceIds, body.data.speedLimitKmh);
      }
      res.json(data);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/groups/:groupId/devices",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.manage"),
  async (req, res) => {
    const groupId = z.string().uuid().safeParse(req.params.groupId);
    const body = z.object({
      deviceIds: z.array(z.number().int().positive()).default([]),
    }).safeParse(req.body);
    if (!groupId.success || !body.success) {
      return res.status(400).json({ error: "Dados de atribuição inválidos" });
    }

    try {
      const { data: group, error: groupError } = await supabaseAdmin
        .from("vehicle_groups")
        .select("organization_id, speed_limit_kmh")
        .eq("id", groupId.data)
        .maybeSingle();
      if (groupError) throw groupError;
      if (!group) return res.status(404).json({ error: "Grupo não encontrado" });
      if (!canManageOrganization(res.locals.appUser, String(group.organization_id))) {
        return res.status(403).json({ error: "Acesso negado ao grupo" });
      }
      const allowedDeviceIds = await getOrganizationDeviceIds(
        String(group.organization_id),
        body.data.deviceIds,
      );
      if (body.data.deviceIds.some((deviceId) => !allowedDeviceIds.has(deviceId))) {
        return res.status(403).json({ error: "Um ou mais veículos não pertencem à organização" });
      }
      const uniqueDeviceIds = uniqueVehicleGroupDeviceIds(body.data.deviceIds);
      const { data: previousMembers, error: previousMembersError } = await supabaseAdmin
        .from("vehicle_group_members")
        .select("traccar_device_id")
        .eq("group_id", groupId.data);
      if (previousMembersError) throw previousMembersError;
      const affectedDeviceIds = [
        ...new Set([
          ...(previousMembers || []).map((member) => Number(member.traccar_device_id)),
          ...uniqueDeviceIds,
        ]),
      ];
      if (uniqueDeviceIds.length) {
        const { data: existingMembers, error: existingMembersError } = await supabaseAdmin
          .from("vehicle_group_members")
          .select("traccar_device_id, group_id")
          .in("traccar_device_id", uniqueDeviceIds);
        if (existingMembersError) throw existingMembersError;
        const conflictingDeviceIds = findVehicleGroupConflicts(
          uniqueDeviceIds,
          existingMembers || [],
          groupId.data,
        );
        if (conflictingDeviceIds.length) {
          return res.status(409).json({
            error: "Um ou mais veículos já pertencem a outro grupo",
          });
        }
      }

      const { error: deleteError } = await supabaseAdmin
        .from("vehicle_group_members")
        .delete()
        .eq("group_id", groupId.data);
      if (deleteError) throw deleteError;

      if (uniqueDeviceIds.length) {
        const { error: insertError } = await supabaseAdmin
          .from("vehicle_group_members")
          .insert(uniqueDeviceIds.map((deviceId) => ({
            organization_id: group.organization_id,
            group_id: groupId.data,
            traccar_device_id: deviceId,
          })));
        if (insertError) throw insertError;
      }

      await auditAction(
        "vehicle_group_devices_updated",
        "group",
        groupId.data,
        res.locals.authUser.id,
        { deviceIds: body.data.deviceIds },
      );
      await syncGroupSpeedLimit(
        uniqueDeviceIds,
        group.speed_limit_kmh as number | null,
      );
      await syncGroupSpeedLimit(
        affectedDeviceIds.filter((deviceId) => !uniqueDeviceIds.includes(deviceId)),
        null,
      );
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/devices/:deviceId/assignment",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("vehicles.edit"),
  async (req, res) => {
    const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
    const body = z.object({
      organizationId: z.string().uuid(),
      responsibleUserId: z.string().uuid().nullable().optional(),
      reason: z.string().trim().max(500).optional(),
    }).safeParse(req.body);
    if (!deviceId.success || !body.success) {
      return res.status(400).json({ error: "Dados de atribuição inválidos" });
    }
    if (!canManageOrganization(res.locals.appUser, body.data.organizationId)) {
      return res.status(403).json({ error: "Acesso negado à organização" });
    }
    if (res.locals.appUser.role === "owner") {
      const quotaError = await checkOrganizationQuota(
        body.data.organizationId,
        "vehicles",
        1,
        deviceId.data,
      );
      if (quotaError) return res.status(403).json({ error: quotaError });
    }

    try {
      const { data: vehicle, error: vehicleError } = await supabaseAdmin
        .from("fleet_vehicles")
        .select("traccar_device_id, organization_id, deleted_at")
        .eq("traccar_device_id", deviceId.data)
        .maybeSingle();
      if (vehicleError) throw vehicleError;
      if (!vehicle || vehicle.deleted_at) {
        return res.status(404).json({ error: "Veículo não encontrado" });
      }
      if (!await canViewActiveDevice(res.locals.appUser, deviceId.data)) {
        return res.status(403).json({ error: "Acesso negado ao veículo" });
      }

      const { error: assignmentError } = await supabaseAdmin.rpc(
        "set_fleet_vehicle_organization_with_quota",
        {
          target_device_id: deviceId.data,
          target_organization_id: body.data.organizationId,
          target_customer_organization_id: body.data.organizationId,
          changed_by_user_id: res.locals.authUser.id,
          responsible_user_id: body.data.responsibleUserId || null,
          assignment_reason: body.data.reason || null,
          enforce_owner_quota: shouldEnforceOrganizationQuota(
            res.locals.appUser.role,
          ),
        },
      );
      if (assignmentError) throw assignmentError;

      await auditAction(
        "vehicle_assigned",
        "vehicle",
        deviceId.data,
        res.locals.authUser.id,
        body.data,
      );
      res.status(204).send();
    } catch (error) {
      const quotaMessage = getOrganizationQuotaErrorMessage(error);
      if (quotaMessage) return res.status(403).json({ error: quotaMessage });
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.get("/api/notifications/channels", requireUser, requirePermission("alerts.view"), async (_req, res) => {
  res.json({
    inApp: true,
    browser: true,
    email: Boolean(config.notificationEmailWebhookUrl),
    whatsapp: Boolean(config.notificationWhatsAppWebhookUrl),
  });
});

app.get("/api/devices", requireUser, requirePermission("vehicles.view"), async (req, res) => {
  const includeDeletedQuery = z.enum(["true", "false"]).optional().safeParse(
    req.query.includeDeleted,
  );
  if (!includeDeletedQuery.success) {
    return res.status(400).json({ error: "Filtro de veículos eliminados inválido" });
  }
  const includeDeleted = includeDeletedQuery.data === "true";
  if (includeDeleted && res.locals.appUser.role !== "developer") {
    return res.status(403).json({ error: "Apenas Programador pode consultar veículos eliminados" });
  }

  try {
    const devices = await traccar.get<Array<{ id: number; name: string; uniqueId?: string }>>("/api/devices");
    const allowedDevices = filterAllowedDevices(res.locals.appUser, devices);
    const deviceIds = allowedDevices.map((device) => device.id);
    if (!deviceIds.length) return res.json([]);

    const { data: vehicleData, error } = await supabaseAdmin
      .from("fleet_vehicles")
      .select("*")
      .in("traccar_device_id", deviceIds);
    if (error) throw error;

    const metadataById = new Map(
      (vehicleData || []).map((vehicle) => [Number(vehicle.traccar_device_id), vehicle]),
    );
    const permissions = res.locals.appUser.effectivePermissions;
    const canViewImei = permissions.includes("sensitive.imei");
    const canViewChassis = permissions.includes("sensitive.chassis");
    const canViewSim = permissions.includes("sensitive.sim");
    res.json(
      allowedDevices
        .filter((device) => {
          const metadata = metadataById.get(device.id);
          return includeDeleted || !metadata?.deleted_at;
        })
        .map((device) => {
        const metadata = metadataById.get(device.id);
        return {
          ...device,
          name: metadata?.name || device.name,
          plate: metadata?.plate || null,
          brand: metadata?.brand || null,
          model: metadata?.model || null,
          year: metadata?.year || null,
          vehicleType: metadata?.vehicle_type || null,
          imei: canViewImei ? metadata?.imei || device.uniqueId || null : null,
          uniqueId: canViewImei ? device.uniqueId || null : null,
          ownerName: metadata?.owner_name || null,
          color: metadata?.color || null,
          photoUrl: metadata?.photo_url || null,
          organizationId: metadata?.organization_id || null,
          customerOrganizationId: metadata?.customer_organization_id || null,
          chassis: canViewChassis ? metadata?.chassis || null : null,
          simPhone: canViewSim ? metadata?.sim_phone || null : null,
          registrationStatus: metadata?.registration_status || "active",
          speedLimitKmh: metadata?.speed_limit_kmh ?? null,
          deletedAt: res.locals.appUser.role === "developer"
            ? metadata?.deleted_at || null
            : null,
          deletedBy: res.locals.appUser.role === "developer"
            ? metadata?.deleted_by || null
            : null,
        };
      }),
    );
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
  },
);

app.post("/api/devices", requireUser, requireRole("developer", "owner"), requirePermission("vehicles.create"), async (req, res) => {
  const body = z
    .object({
      name: z.string().trim().min(2).max(100),
      plate: z.string().trim().min(1).max(30),
      brand: z.string().trim().max(50).optional(),
      model: z.string().trim().max(50).optional(),
      year: z.coerce.number().int().min(1900).max(2100).optional(),
      vehicleType: z.string().trim().max(50).optional(),
      imei: z.string().trim().min(8).max(30),
      ownerName: z.string().trim().max(100).optional(),
      color: z.string().trim().max(30).optional(),
      photoUrl: z.string().trim().url().optional().or(z.literal("")),
      organizationId: z.string().uuid().optional(),
      customerOrganizationId: z.string().uuid().optional(),
      chassis: z.string().trim().max(100).optional(),
      simPhone: z.string().trim().max(50).optional(),
      registrationStatus: z.enum(["active", "inactive", "suspended"]).optional(),
      speedLimitKmh: speedLimitKmhSchema.optional(),
    })
    .safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  const appUser = res.locals.appUser;
  const organizationId = body.data.organizationId ||
    body.data.customerOrganizationId ||
    (appUser.role === "owner" ? appUser.organizationId : null);
  if (appUser.role === "owner" && !organizationId) {
    return res.status(403).json({ error: "A organização do utilizador não está configurada" });
  }
  if (!canManageVehicleOrganizations(
    appUser,
    organizationId,
    body.data.customerOrganizationId,
  )) {
    return res.status(403).json({ error: "Acesso negado à organização" });
  }
  if (appUser.role === "owner" && organizationId) {
    const quotaError = await checkOrganizationQuota(organizationId, "vehicles");
    if (quotaError) return res.status(403).json({ error: quotaError });
  }

  try {
    const traccarDevice = await traccar.post<{ id: number } & Record<string, unknown>>(
      "/api/devices",
      {
        name: body.data.name,
        uniqueId: body.data.imei,
        category: body.data.vehicleType || "car",
        ...(body.data.speedLimitKmh === undefined || body.data.speedLimitKmh === null
          ? {}
          : {
              attributes: withTraccarSpeedLimit(
                { attributes: {} },
                body.data.speedLimitKmh,
              ).attributes,
            }),
      },
    );

    const { error } = await supabaseAdmin.rpc("create_fleet_vehicle_with_quota", {
      vehicle_data: {
        traccar_device_id: traccarDevice.id,
        name: body.data.name,
        plate: body.data.plate || null,
        brand: body.data.brand || null,
        model: body.data.model || null,
        year: body.data.year || null,
        vehicle_type: body.data.vehicleType || null,
        imei: body.data.imei,
        owner_name: body.data.ownerName || null,
        color: body.data.color || null,
        photo_url: body.data.photoUrl || null,
        organization_id: organizationId,
        customer_organization_id: body.data.customerOrganizationId || null,
        chassis: body.data.chassis || null,
        sim_phone: body.data.simPhone || null,
        registration_status: body.data.registrationStatus || "active",
        speed_limit_kmh: body.data.speedLimitKmh ?? null,
      },
      enforce_owner_quota: shouldEnforceOrganizationQuota(appUser.role),
    });
    if (error) {
      try {
        await traccar.delete(`/api/devices/${traccarDevice.id}`);
      } catch (cleanupError) {
        console.error(
          "Traccar cleanup failed after fleet vehicle persistence error:",
          (cleanupError as Error).message,
        );
        return res.status(502).json({
          error: "Não foi possível guardar o veículo nem reverter a criação no Traccar",
        });
      }

      const quotaMessage = getOrganizationQuotaErrorMessage(error);
      if (quotaMessage) return res.status(403).json({ error: quotaMessage });
      throw error;
    }

    await auditAction(
      "vehicle_created",
      "vehicle",
      traccarDevice.id,
      res.locals.authUser.id,
      { fields: Object.keys(body.data) },
    );

    res.status(201).json({
      id: traccarDevice.id,
      uniqueId: body.data.imei,
      ...body.data,
    });
  } catch (error) {
    const quotaMessage = getOrganizationQuotaErrorMessage(error);
    if (quotaMessage) return res.status(403).json({ error: quotaMessage });
    res.status(500).json({ error: (error as Error).message });
  }
});

app.put("/api/devices/:deviceId", requireUser, requireRole("developer", "owner"), requirePermission("vehicles.edit"), async (req, res) => {
  const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
  const body = z
    .object({
      name: z.string().trim().min(2).max(100).optional(),
      plate: z.string().trim().min(1).max(30).optional(),
      brand: z.string().trim().max(50).optional(),
      model: z.string().trim().max(50).optional(),
      year: z.coerce.number().int().min(1900).max(2100).optional(),
      vehicleType: z.string().trim().max(50).optional(),
      imei: z.string().trim().min(8).max(30).optional(),
      ownerName: z.string().trim().max(100).optional(),
      color: z.string().trim().max(30).optional(),
      photoUrl: z.string().trim().url().optional().or(z.literal("")).optional(),
      organizationId: z.string().uuid().optional(),
      customerOrganizationId: z.string().uuid().optional(),
      chassis: z.string().trim().max(100).optional(),
      simPhone: z.string().trim().max(50).optional(),
      registrationStatus: z.enum(["active", "inactive", "suspended"]).optional(),
      speedLimitKmh: speedLimitKmhSchema.optional(),
    })
    .safeParse(req.body);
  if (!deviceId.success || !body.success) {
    return res.status(400).json({ error: "Dados do veículo inválidos" });
  }
  const appUser = res.locals.appUser;
  const organizationId = body.data.organizationId ||
    (appUser.role === "owner" ? appUser.organizationId : null);
  if (appUser.role === "owner" && !organizationId) {
    return res.status(403).json({ error: "A organização do utilizador não está configurada" });
  }
  if (!canManageVehicleOrganizations(
    appUser,
    organizationId,
    body.data.customerOrganizationId,
  )) {
    return res.status(403).json({ error: "Acesso negado à organização" });
  }
  if (appUser.role === "owner" && organizationId) {
    const quotaError = await checkOrganizationQuota(
      organizationId,
      "vehicles",
      1,
      deviceId.data,
    );
    if (quotaError) return res.status(403).json({ error: quotaError });
  }

  try {
    const id = deviceId.data;
    if (!await canViewActiveDevice(appUser, id)) {
      return res.status(403).json({ error: "Acesso negado ao veículo" });
    }
    const { data: existingVehicle, error: existingVehicleError } = await supabaseAdmin
      .from("fleet_vehicles")
      .select("deleted_at, speed_limit_kmh, organization_id, customer_organization_id")
      .eq("traccar_device_id", id)
      .maybeSingle();
    if (existingVehicleError) throw existingVehicleError;
    if (existingVehicle?.deleted_at) {
      return res.status(404).json({ error: "Veículo eliminado" });
    }
    const traccarDevice = await traccar.get<
      TraccarDeviceWithAttributes & {
        id: number;
        name: string;
        uniqueId: string;
        category?: string;
        [key: string]: unknown;
      }
    >(
      `/api/devices/${id}`,
    );
    let traccarUpdate = {
      ...traccarDevice,
      name: body.data.name ?? traccarDevice.name,
      uniqueId: body.data.imei ?? traccarDevice.uniqueId,
      category: body.data.vehicleType ?? traccarDevice.category,
    };
    if (body.data.speedLimitKmh !== undefined) {
      const groupSpeedLimitKmh = await getGroupSpeedLimitForDevice(id);
      traccarUpdate = withTraccarSpeedLimit(
        traccarUpdate,
        resolveSpeedLimitKmh(body.data.speedLimitKmh, groupSpeedLimitKmh),
      );
    }
    if (body.data.speedLimitKmh === undefined) {
      await traccar.put(`/api/devices/${id}`, traccarUpdate);
    }

    const metadataUpdate: Record<string, unknown> = {};
    if (body.data.name !== undefined) metadataUpdate.name = body.data.name;
    if (body.data.plate !== undefined) metadataUpdate.plate = body.data.plate || null;
    if (body.data.brand !== undefined) metadataUpdate.brand = body.data.brand || null;
    if (body.data.model !== undefined) metadataUpdate.model = body.data.model || null;
    if (body.data.year !== undefined) metadataUpdate.year = body.data.year;
    if (body.data.vehicleType !== undefined) metadataUpdate.vehicle_type = body.data.vehicleType;
    if (body.data.imei !== undefined) metadataUpdate.imei = body.data.imei;
    if (body.data.ownerName !== undefined) metadataUpdate.owner_name = body.data.ownerName || null;
    if (body.data.color !== undefined) metadataUpdate.color = body.data.color || null;
    if (body.data.photoUrl !== undefined) metadataUpdate.photo_url = body.data.photoUrl || null;
    if (body.data.organizationId !== undefined || appUser.role === "owner") {
      metadataUpdate.organization_id = organizationId;
    }
    if (body.data.customerOrganizationId !== undefined) {
      metadataUpdate.customer_organization_id = body.data.customerOrganizationId;
    }
    if (body.data.chassis !== undefined) metadataUpdate.chassis = body.data.chassis || null;
    if (body.data.simPhone !== undefined) metadataUpdate.sim_phone = body.data.simPhone || null;
    if (body.data.registrationStatus !== undefined) metadataUpdate.registration_status = body.data.registrationStatus;
    if (body.data.speedLimitKmh !== undefined) {
      metadataUpdate.speed_limit_kmh = body.data.speedLimitKmh;
    }
    metadataUpdate.updated_at = new Date().toISOString();

    const vehicleData = {
      traccar_device_id: id,
      name: traccarUpdate.name,
      ...metadataUpdate,
    };
    const { error } = await supabaseAdmin.rpc("upsert_fleet_vehicle_with_quota", {
      vehicle_data: vehicleData,
      enforce_owner_quota: shouldEnforceOrganizationQuota(appUser.role),
    });
    if (error) {
      const quotaMessage = getOrganizationQuotaErrorMessage(error);
      if (quotaMessage) {
        if (body.data.speedLimitKmh === undefined) {
          try {
            await traccar.put(`/api/devices/${id}`, traccarDevice);
          } catch (rollbackError) {
            console.error(
              "Traccar rollback failed after atomic quota rejection:",
              (rollbackError as Error).message,
            );
            return res.status(502).json({
              error: "A quota impediu a gravação, mas não foi possível reverter o Traccar",
            });
          }
        }
        return res.status(403).json({ error: quotaMessage });
      }
      if (error.message.startsWith("vehicle_not_found:")) {
        return res.status(404).json({ error: "Veículo não encontrado" });
      }
      throw error;
    }

    await auditAction(
      body.data.speedLimitKmh !== undefined
        ? "vehicle_speed_limit_updated"
        : "vehicle_updated",
      "vehicle",
      id,
      res.locals.authUser.id,
      body.data.speedLimitKmh !== undefined
        ? {
            previousLimitKmh: existingVehicle?.speed_limit_kmh ?? null,
            speedLimitKmh: body.data.speedLimitKmh,
          }
        : { changedFields: Object.keys(body.data) },
    );
    if (body.data.speedLimitKmh !== undefined) {
      await traccar.put(`/api/devices/${id}`, traccarUpdate);
    }
    res.json({ id, ...body.data, name: traccarUpdate.name, uniqueId: traccarUpdate.uniqueId });
  } catch (error) {
    const quotaMessage = getOrganizationQuotaErrorMessage(error);
    if (quotaMessage) return res.status(403).json({ error: quotaMessage });
    res.status(500).json({ error: (error as Error).message });
  }
});

app.delete("/api/devices/:deviceId", requireUser, requireRole("developer", "owner"), requirePermission("vehicles.edit"), async (req, res) => {
  const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
  if (!deviceId.success) return res.status(400).json({ error: "Veículo inválido" });

  try {
    const id = deviceId.data;
    if (!await canViewActiveDevice(res.locals.appUser, id)) {
      return res.status(403).json({ error: "Acesso negado ao veículo" });
    }
    const deletedAt = new Date().toISOString();
    const { data: existingVehicle, error: existingVehicleError } = await supabaseAdmin
      .from("fleet_vehicles")
      .select("traccar_device_id, plate, deleted_at")
      .eq("traccar_device_id", id)
      .maybeSingle();
    if (existingVehicleError) throw existingVehicleError;
    if (existingVehicle?.deleted_at) {
      return res.status(404).json({ error: "Veículo não encontrado" });
    }

    let vehicle: { traccar_device_id: number; plate: string | null } | null;
    if (existingVehicle) {
      const { data, error } = await supabaseAdmin
        .from("fleet_vehicles")
      .update({
        deleted_at: deletedAt,
        deleted_by: res.locals.authUser.id,
        updated_at: deletedAt,
      })
      .eq("traccar_device_id", id)
      .is("deleted_at", null)
      .select("traccar_device_id, plate")
      .maybeSingle();
      if (error) throw error;
      vehicle = data;
    } else {
      const traccarDevice = await traccar.get<{ id: number; name: string }>(
        `/api/devices/${id}`,
      );
      const { data, error } = await supabaseAdmin
        .from("fleet_vehicles")
        .insert({
          traccar_device_id: id,
          name: traccarDevice.name,
          deleted_at: deletedAt,
          deleted_by: res.locals.authUser.id,
          updated_at: deletedAt,
        })
        .select("traccar_device_id, plate")
        .maybeSingle();
      if (error) throw error;
      vehicle = data;
    }
    if (!vehicle) return res.status(404).json({ error: "Veículo não encontrado" });

    markDeviceDeleted(id);
    await auditAction(
      "vehicle_deleted",
      "vehicle",
      id,
      res.locals.authUser.id,
      { plate: vehicle.plate || "Sem matrícula", deletedAt },
    );
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.post("/api/devices/:deviceId/restore", requireUser, requireRole("developer"), requirePermission("vehicles.edit"), async (req, res) => {
  const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
  if (!deviceId.success) return res.status(400).json({ error: "Veículo inválido" });

  try {
    const { data: vehicle, error } = await supabaseAdmin
      .from("fleet_vehicles")
      .update({
        deleted_at: null,
        deleted_by: null,
        updated_at: new Date().toISOString(),
      })
      .eq("traccar_device_id", deviceId.data)
      .not("deleted_at", "is", null)
      .select("traccar_device_id, plate")
      .maybeSingle();
    if (error) throw error;
    if (!vehicle) return res.status(404).json({ error: "Veículo eliminado não encontrado" });

    markDeviceRestored(deviceId.data);
    await auditAction(
      "vehicle_restored",
      "vehicle",
      deviceId.data,
      res.locals.authUser.id,
      { plate: vehicle.plate || "Sem matrícula" },
    );
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.get("/api/geofences", requireUser, requireRole("developer", "owner", "manager"), requirePermission("geofences.view"), async (_req, res) => {
  try {
    res.json(await getVisibleGeofences(res.locals.appUser));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.post("/api/geofences", requireUser, requireRole("developer", "owner"), requirePermission("geofences.create"), async (req, res) => {
  const body = z
    .object({
      name: z.string().trim().min(2).max(100),
      description: z.string().trim().max(500).optional(),
      area: z.string().trim().min(8).max(10000),
      calendarId: z.coerce.number().int().positive().optional(),
      deviceIds: z.array(z.number().int().positive()).min(1),
    })
    .safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  try {
    const visibleDeviceIds = new Set(await filterVisibleDeviceIds(
      res.locals.appUser,
      body.data.deviceIds,
    ));
    if (body.data.deviceIds.some((deviceId) => !visibleDeviceIds.has(deviceId))) {
      return res.status(403).json({ error: "Acesso negado a um ou mais veículos" });
    }
    const geofence = await traccar.post<{ id: number } & Record<string, unknown>>(
      "/api/geofences",
      {
        name: body.data.name,
        description: body.data.description || "",
        area: body.data.area,
        calendarId: body.data.calendarId,
        attributes: {},
      },
    );

    try {
      await assignGeofenceToDevices(
        body.data.deviceIds,
        geofence.id,
        (permission) => traccar.postNoContent("/api/permissions", permission),
      );
    } catch (error) {
      console.error("Traccar geofence assignment failed:", error);
      try {
        await traccar.delete(`/api/geofences/${geofence.id}`);
      } catch (cleanupError) {
        console.error("Geofence cleanup failed after assignment error:", cleanupError);
        return res.status(502).json({
          error: "A geocerca pode ter sido criada sem atribuição. Verifique a lista antes de tentar novamente.",
        });
      }
      return res.status(502).json({
        error: "Não foi possível atribuir a geocerca aos veículos; a criação foi revertida.",
      });
    }
    await auditAction(
      "geofence_created",
      "geofence",
      geofence.id,
      res.locals.authUser.id,
      { name: body.data.name, deviceIds: body.data.deviceIds },
    );
    res.status(201).json(geofence);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.delete("/api/geofences/:geofenceId", requireUser, requireRole("developer", "owner"), requirePermission("geofences.delete"), async (req, res) => {
  const parsed = z.coerce.number().int().positive().safeParse(req.params.geofenceId);
  if (!parsed.success) return res.status(400).json({ error: "Geocerca inválida" });
  try {
    if (res.locals.appUser.role !== "developer") {
      const visibleGeofences = await getVisibleGeofences(res.locals.appUser);
      if (!visibleGeofences.some((geofence) => geofence.id === parsed.data)) {
        return res.status(403).json({ error: "Acesso negado à geocerca" });
      }
    }
    await traccar.delete(`/api/geofences/${parsed.data}`);
    await auditAction(
      "geofence_deleted",
      "geofence",
      parsed.data,
      res.locals.authUser.id,
    );
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.post("/api/geofences/:geofenceId/devices", requireUser, requireRole("developer", "owner"), requirePermission("geofences.edit"), async (req, res) => {
  const geofenceId = z.coerce.number().int().positive().safeParse(req.params.geofenceId);
  const body = z.object({
    deviceIds: z.array(z.number().int().positive()).min(1),
  }).safeParse(req.body);
  if (!geofenceId.success || !body.success) {
    return res.status(400).json({ error: "Dados de atribuição inválidos" });
  }
  try {
    if (res.locals.appUser.role !== "developer") {
      const visibleGeofences = await getVisibleGeofences(res.locals.appUser);
      if (!visibleGeofences.some((geofence) => geofence.id === geofenceId.data)) {
        return res.status(403).json({ error: "Acesso negado à geocerca" });
      }
    }
    const visibleDeviceIds = new Set(await filterVisibleDeviceIds(
      res.locals.appUser,
      body.data.deviceIds,
    ));
    if (body.data.deviceIds.some((deviceId) => !visibleDeviceIds.has(deviceId))) {
      return res.status(403).json({ error: "Acesso negado a um ou mais veículos" });
    }
    await assignGeofenceToDevices(
      body.data.deviceIds,
      geofenceId.data,
      (permission) => traccar.postNoContent("/api/permissions", permission),
    );
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.post(
  "/api/devices/:deviceId/commands",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("engine.remote_command"),
  async (req, res) => {
  const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
  const body = z
    .object({
      type: z.enum(["engineStop", "engineResume"]),
      confirmation: z.literal("CONFIRMAR"),
      reason: z.string().trim().min(3).max(500),
    })
    .safeParse(req.body);
  if (!deviceId.success || !body.success) {
    return res.status(400).json({ error: "Comando ou confirmação inválidos" });
  }

  try {
    const { data: vehicle, error: vehicleError } = await supabaseAdmin
      .from("fleet_vehicles")
      .select("plate, deleted_at")
      .eq("traccar_device_id", deviceId.data)
      .maybeSingle();
    if (vehicleError) throw vehicleError;
    if (vehicle?.deleted_at) {
      return res.status(404).json({ error: "Veículo eliminado" });
    }
    const plate = vehicle?.plate || "Sem matrícula";

    if (body.data.type === "engineStop") {
      const now = new Date();
      const safetyError = await getEngineStopSafetyErrorForRole(
        res.locals.appUser.role,
        async () => {
          const positions = await traccar.get<Array<{
            fixTime?: string;
            speed?: number;
            attributes?: Record<string, unknown>;
          }>>("/api/positions", {
            deviceId: deviceId.data,
            from: new Date(now.getTime() - 10 * 60 * 1000).toISOString(),
            to: now.toISOString(),
          });
          return positions
            .filter((position) => Number.isFinite(Date.parse(position.fixTime || "")))
            .sort((a, b) => Date.parse(b.fixTime || "") - Date.parse(a.fixTime || ""))[0] || null;
        },
        now.getTime(),
      );
      if (safetyError) {
        await auditAction(
          "remote_engine_stop",
          "vehicle",
          deviceId.data,
          res.locals.authUser.id,
          { plate, reason: body.data.reason, result: "rejected" },
        );
        return res.status(409).json({ error: safetyError });
      }
    }

    let command: { id?: number } & Record<string, unknown>;
    try {
      command = await traccar.post<{ id?: number } & Record<string, unknown>>(
        "/api/commands/send",
        {
          deviceId: deviceId.data,
          type: body.data.type,
          attributes: {},
        },
      );
    } catch (error) {
      await auditAction(
        body.data.type === "engineStop"
          ? "remote_engine_stop"
          : "remote_engine_resume",
        "vehicle",
        deviceId.data,
        res.locals.authUser.id,
        {
          plate,
          reason: body.data.reason,
          result: "failed",
        },
      );
      throw error;
    }
    await auditAction(
      body.data.type === "engineStop"
        ? "remote_engine_stop"
        : "remote_engine_resume",
      "vehicle",
      deviceId.data,
      res.locals.authUser.id,
      {
        plate,
        reason: body.data.reason,
        confirmed: true,
        result: "accepted_by_traccar",
      },
    );
    res.status(201).json({
      id: command.id,
      deviceId: deviceId.data,
      type: body.data.type,
    });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.get("/api/positions", requireUser, requirePermission("map.view"), async (req, res) => {
  const parsed = positionQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  if (parsed.data.from || parsed.data.to) {
    if (!parsed.data.from || !parsed.data.to) {
      return res.status(400).json({ error: "É necessário indicar o intervalo completo" });
    }
    const playbackError = getPlaybackRangeError(
      res.locals.appUser,
      parsed.data.from,
      parsed.data.to,
    );
    if (playbackError) return res.status(403).json({ error: playbackError });
  }
  try {
    const appUser = res.locals.appUser;
    const positions = await traccar.get<Array<{ deviceId: number }>>(
      "/api/positions",
      parsed.data,
    );
    const assignedPositions = positions.filter((position) =>
      canViewDevice(appUser, position.deviceId),
    );
    const visibleDeviceIds = new Set(await filterVisibleDeviceIds(
      appUser,
      assignedPositions.map((position) => position.deviceId),
    ));
    res.json(assignedPositions.filter((position) => visibleDeviceIds.has(position.deviceId)));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.get("/api/reports/route", requireUser, requirePermission("trips.view"), async (req, res) => {
  const parsed = reportRangeQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const playbackError = getPlaybackRangeError(
    res.locals.appUser,
    parsed.data.from,
    parsed.data.to,
  );
  if (playbackError) return res.status(403).json({ error: playbackError });
  try {
    if (!await canViewActiveDevice(res.locals.appUser, parsed.data.deviceId)) {
      return res.status(403).json({ error: "Acesso negado ao veículo" });
    }
    res.json(await traccar.get("/api/reports/route", parsed.data));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.get("/api/events", requireUser, requirePermission("alerts.view"), async (req, res) => {
  const parsed = reportRangeQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const playbackError = getPlaybackRangeError(
    res.locals.appUser,
    parsed.data.from,
    parsed.data.to,
  );
  if (playbackError) return res.status(403).json({ error: playbackError });
  try {
    if (!await canViewActiveDevice(res.locals.appUser, parsed.data.deviceId)) {
      return res.status(403).json({ error: "Acesso negado ao veículo" });
    }
    res.json(await traccar.get("/api/events", parsed.data));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.use("/api/reports/trips", createTripReportsRouter({
  authenticate: requireUser,
  requireTripsPermission: requirePermission("trips.view"),
  getUser: (response) => response.locals.appUser,
  canViewDevices: async (appUser, deviceIds) => {
    const visibleDeviceIds = await filterVisibleDeviceIds(appUser, deviceIds);
    return visibleDeviceIds.length === deviceIds.length;
  },
  getPlaybackRangeError,
  getTrips: async (params) => {
    const key = reportCacheKey("/api/reports/trips", params);
    const cached = getCachedReport(key);
    if (cached !== undefined) {
      if (!Array.isArray(cached)) throw new TypeError("Invalid cached trips report.");
      return cached;
    }
    const value = await traccar.get<unknown[]>("/api/reports/trips", params);
    setCachedReport(key, value);
    return value;
  },
  onFetchError: (deviceId, error) => {
    console.error(`Traccar trip report failed for device ${deviceId}:`, error);
  },
}));

app.get("/api/reports/stops", requireUser, requirePermission("trips.view"), async (req, res) => {
  const parsed = reportRangeQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const playbackError = getPlaybackRangeError(
    res.locals.appUser,
    parsed.data.from,
    parsed.data.to,
  );
  if (playbackError) return res.status(403).json({ error: playbackError });
  try {
    if (!await canViewActiveDevice(res.locals.appUser, parsed.data.deviceId)) {
      return res.status(403).json({ error: "Acesso negado ao veículo" });
    }
    const key = reportCacheKey("/api/reports/stops", parsed.data);
    const cached = getCachedReport(key);
    if (cached !== undefined) {
      res.setHeader("Cache-Control", "private, max-age=15");
      return res.json(cached);
    }
    const value = await traccar.get("/api/reports/stops", parsed.data);
    setCachedReport(key, value);
    res.setHeader("Cache-Control", "private, max-age=15");
    res.json(value);
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.get("/api/reports/summary", requireUser, requirePermission("reports.view"), async (req, res) => {
  const parsed = summaryQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const playbackError = getPlaybackRangeError(
    res.locals.appUser,
    parsed.data.from,
    parsed.data.to,
  );
  if (playbackError) return res.status(403).json({ error: playbackError });
  try {
    if (!await canViewActiveDevice(res.locals.appUser, parsed.data.deviceId)) {
      return res.status(403).json({ error: "Acesso negado ao veículo" });
    }
    res.json(await traccar.get("/api/reports/summary", parsed.data));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.get("/api/alerts", requireUser, requirePermission("alerts.view"), async (_req, res) => {
  try {
    const appUser = res.locals.appUser;
    const deviceIds =
      appUser.role === "developer" || appUser.role === "owner"
        ? undefined
        : appUser.deviceIds;
    const alerts = await alertStore.list(deviceIds);
    const visibleDeviceIds = new Set(await filterVisibleDeviceIds(
      appUser,
      alerts.map((alert) => Number(alert.device_id)),
    ));
    res.json(alerts.filter((alert) => visibleDeviceIds.has(Number(alert.device_id))));
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.post(
  "/api/alerts/:eventId/ack",
  requireUser,
  requireRole("developer", "owner", "manager"),
  requirePermission("alerts.acknowledge"),
  async (req, res) => {
    const eventId = z.coerce.number().int().positive().safeParse(req.params.eventId);
    if (!eventId.success) return res.status(400).json({ error: "Alerta inválido" });
    const body = z
      .object({
        status: z.enum(["acknowledged", "resolved"]),
        notes: z.string().max(2000).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    try {
      const appUser = res.locals.appUser;
      const { data: alert, error: alertError } = await supabaseAdmin
        .from("alerts")
        .select("device_id")
        .eq("event_id", eventId.data)
        .maybeSingle();
      if (alertError) throw alertError;
      if (!alert) return res.status(404).json({ error: "Alerta não encontrado" });
      if (!await canViewActiveDevice(appUser, Number(alert.device_id))) {
        return res.status(403).json({ error: "Acesso negado ao veículo" });
      }
      const allowedDeviceIds =
        appUser.role === "developer" || appUser.role === "owner"
          ? undefined
          : appUser.deviceIds;
      const updatedAlert = await alertStore.updateStatus(
        eventId.data,
        body.data,
        res.locals.authUser.id,
        allowedDeviceIds,
      );
      await auditAction(
        `alert_${body.data.status}`,
        "alert",
        eventId.data,
        res.locals.authUser.id,
        { notes: body.data.notes || null },
      );
      res.json(updatedAlert);
    } catch (error) {
      if (error instanceof AlertStoreError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.get("/api/audit", requireUser, requireRole("developer", "owner"), requirePermission("audit.view"), async (req, res) => {
  const parsed = auditQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "Filtros de auditoria inválidos." });
  }

  try {
    const appUser = res.locals.appUser;
    let query = supabaseAdmin
      .from("action_audit")
      .select(
        "id, action, entity_type, entity_id, user_id, details, created_at, organization_id",
        { count: "exact" },
      );
    if (parsed.data.from) query = query.gte("created_at", parsed.data.from);
    if (parsed.data.to) query = query.lte("created_at", parsed.data.to);
    if (parsed.data.userId) query = query.eq("user_id", parsed.data.userId);
    if (parsed.data.entity) query = query.eq("entity_type", parsed.data.entity);
    if (parsed.data.entityId) query = query.eq("entity_id", parsed.data.entityId);
    if (appUser.role === "owner") {
      const organizationIds: string[] = [];
      if (appUser.organizationId) {
        const { data: organizationTree, error: treeError } = await supabaseAdmin.rpc(
          "get_organization_tree",
          { root_organization_id: appUser.organizationId },
        );
        if (treeError) throw treeError;
        const treeRows = (organizationTree || []) as OrganizationTreeRow[];
        if (
          treeRows.some((row) => row.depth_limit_exceeded) ||
          !treeRows.some((row) => row.organization_id === appUser.organizationId)
        ) {
          throw new Error("Hierarquia da organização inválida para consulta de auditoria.");
        }
        const scopedOrganizationIds = getOrganizationSubtreeIds(
          appUser.organizationId,
          treeRows,
        );
        organizationIds.push(...scopedOrganizationIds);
      }
      query = query.or(buildOwnerAuditScope(appUser.id, organizationIds));
    }

    const offset = (parsed.data.page - 1) * parsed.data.pageSize;
    const { data, error, count } = await query
      .order("created_at", { ascending: false })
      .range(offset, offset + parsed.data.pageSize - 1);
    if (error) throw error;

    const rows = data || [];
    const userIds = [...new Set(
      rows
        .map((entry) => entry.user_id)
        .filter((userId): userId is string => typeof userId === "string"),
    )];
    let displayNameByUserId = new Map<string, string>();
    if (userIds.length) {
      const { data: profiles, error: profilesError } = await supabaseAdmin
        .from("app_profiles")
        .select("user_id, display_name")
        .in("user_id", userIds);
      if (profilesError) throw profilesError;
      displayNameByUserId = new Map(
        (profiles || [])
          .filter((profile) => typeof profile.display_name === "string")
          .map((profile) => [profile.user_id, profile.display_name as string]),
      );
    }

    res.json({
      entries: rows.map((entry) => ({
        id: entry.id,
        action: entry.action,
        entity_type: entry.entity_type,
        entity_id: entry.entity_id,
        user_id: entry.user_id,
        actor_display_name: entry.user_id
          ? displayNameByUserId.get(entry.user_id) || null
          : null,
        details: redactAuditDetails(entry.details),
        created_at: entry.created_at,
      })),
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / parsed.data.pageSize),
    });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.get("/api/notifications", requireUser, requirePermission("alerts.view"), async (_req, res) => {
  try {
    const appUser = res.locals.appUser;
    let query = supabaseAdmin
      .from("notifications")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    if (appUser.role !== "developer" && appUser.role !== "owner") {
      if (!appUser.deviceIds.length) return res.json([]);
      query = query.in("device_id", appUser.deviceIds);
    }
    const { data, error } = await query;
    if (error) throw error;
    const notifications = data || [];
    const visibleDeviceIds = new Set(await filterVisibleDeviceIds(
      appUser,
      notifications.map((notification) => Number(notification.device_id)),
    ));
    res.json(notifications.filter((notification) =>
      visibleDeviceIds.has(Number(notification.device_id)),
    ));
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.post("/api/notifications/:notificationId/read", requireUser, requirePermission("alerts.view"), async (req, res) => {
  const notificationId = z.coerce.number().int().positive().safeParse(req.params.notificationId);
  if (!notificationId.success) return res.status(400).json({ error: "Notificação inválida" });

  try {
    const appUser = res.locals.appUser;
    const existing = await supabaseAdmin
      .from("notifications")
      .select("device_id, status")
      .eq("id", notificationId.data)
      .maybeSingle();
    if (existing.error) throw existing.error;
    if (!existing.data) return res.status(404).json({ error: "Notificação não encontrada" });
    const deviceId = Number(existing.data.device_id);
    if (!await canViewActiveDevice(appUser, deviceId)) {
      return res.status(403).json({ error: "Acesso negado à notificação" });
    }

    if (existing.data.status !== "read") {
      const { data, error } = await supabaseAdmin
        .from("notifications")
        .update({ status: "read" })
        .eq("id", notificationId.data)
        .eq("device_id", deviceId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: "Notificação não encontrada" });
    }

    res.json({ id: notificationId.data, status: "read" });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.get("/api/live", requireUser, requirePermission("map.view"), async (req, res) => {
  try {
    const appUser = res.locals.appUser;
    const deletedDeviceIds = appUser.role === "developer"
      ? []
      : await getDeletedDeviceIds();
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    res.write(": connected\n\n");

    addLiveClient(res, appUser, deletedDeviceIds);
    const heartbeat = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(heartbeat);
        return;
      }
      res.write(": keepalive\n\n");
    }, 15_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      removeLiveClient(res);
    });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.get(
  "/api/access/me",
  requireUser,
  async (_req, res) => {
    res.json(res.locals.appUser);
  },
);

app.use(
  "/api/access/me/profile",
  createOwnProfileRouter({
    authenticate: requireUser,
    loadProfile: async (res) => {
      const authUser = res.locals.authUser;
      const appUser = res.locals.appUser;
      let organizationName: string | null = null;
      if (appUser.organizationId) {
        const { data, error } = await supabaseAdmin
          .from("organizations")
          .select("name")
          .eq("id", appUser.organizationId)
          .maybeSingle();
        if (error) throw error;
        organizationName = typeof data?.name === "string" ? data.name : null;
      }

      const metadata = authUser.user_metadata;
      return {
        id: authUser.id,
        userId: authUser.id,
        email: authUser.email || null,
        displayName: appUser.displayName,
        role: appUser.role,
        organizationId: appUser.organizationId,
        organizationName,
        contact: typeof metadata?.contact === "string" ? metadata.contact : null,
        whatsapp: typeof metadata?.whatsapp === "string" ? metadata.whatsapp : null,
        emailVerificationRequired: Boolean(authUser.new_email),
      };
    },
  }),
);

app.put(
  "/api/access/me/profile",
  requireUser,
  async (req, res) => {
    const body = z.object({
      displayName: z.string().trim().min(2).max(100),
    }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: "Nome de perfil inválido" });
    try {
      const userId = res.locals.authUser.id;
      const { error } = await supabaseAdmin
        .from("app_profiles")
        .update({ display_name: body.data.displayName })
        .eq("user_id", userId);
      if (error) throw error;
      await auditAction(
        "own_profile_updated",
        "user",
        userId,
        userId,
        { displayName: body.data.displayName },
      );
      res.json({ displayName: body.data.displayName });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/me/password",
  requireUser,
  async (req, res) => {
    const body = z.object({
      password: z.string().min(12).max(200),
    }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: "Password mínima de 12 caracteres" });
    try {
      const userId = res.locals.authUser.id;
      const { data, error } = await supabaseAdmin.auth.admin.updateUserById(
        userId,
        { password: body.data.password },
      );
      if (error || !data.user) {
        return res.status(400).json({ error: "Não foi possível alterar a password" });
      }
      await revokeUserSessions(userId);
      await auditAction(
        "own_password_updated",
        "user",
        userId,
        userId,
      );
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/me/revoke-sessions",
  requireUser,
  async (_req, res) => {
    try {
      const userId = res.locals.authUser.id;
      await revokeUserSessions(userId);
      await auditAction(
        "own_sessions_revoked",
        "user",
        userId,
        userId,
      );
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.get(
  "/api/access/users",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (_req, res) => {
    try {
      const appUser = res.locals.appUser;
      const [
        { data: authUsers, error: authError },
        { data: profiles, error: profilesError },
        { data: assignments, error: assignmentsError },
        { data: userPermissions, error: permissionsError },
      ] =
        await Promise.all([
          supabaseAdmin.auth.admin.listUsers(),
          supabaseAdmin
            .from("app_profiles")
            .select("user_id, role, display_name, disabled, blocked_until, deleted_at, deletion_reason, organization_id, created_at"),
          supabaseAdmin
            .from("user_devices")
            .select("user_id, traccar_device_id"),
          supabaseAdmin
            .from("user_permissions")
            .select("user_id, preset, permissions, sensitive_permissions, playback_max_days"),
        ]);
      if (authError) throw authError;
      if (profilesError) throw profilesError;
      if (assignmentsError) throw assignmentsError;
      if (permissionsError) throw permissionsError;

      const profileMap = new Map(
        (profiles || []).map((profile) => [profile.user_id, profile]),
      );
      const permissionMap = new Map(
        (userPermissions || []).map((permission) => [permission.user_id, permission]),
      );
      const visibleProfiles = (profiles || []).filter((profile) =>
        canManageUser(appUser, {
          role: profile.role,
          organizationId: profile.organization_id,
        }),
      );
      const organizationIds = Array.from(new Set(
        visibleProfiles
          .map((profile) => profile.organization_id)
          .filter((id): id is string => Boolean(id)),
      ));
      const organizationPlaybackDays = new Map(
        await Promise.all(organizationIds.map(async (organizationId) => {
          const access = await getOrganizationPlanChain(organizationId);
          return [
            organizationId,
            typeof access.limits.playbackDays === "number"
              ? access.limits.playbackDays
              : 0,
          ] as const;
        })),
      );
      const users = (authUsers?.users || [])
        .filter((user) => {
          if (appUser.role === "developer") return true;
          const profile = profileMap.get(user.id);
          if (!profile) return false;
          return canManageUser(appUser, {
            role: profile.role,
            organizationId: profile.organization_id,
          });
        })
        .map((user) => {
          const profile = profileMap.get(user.id) as
            | {
                role: string;
                display_name: string | null;
                disabled: boolean;
                blocked_until: string | null;
                deleted_at: string | null;
                deletion_reason: string | null;
                organization_id: string | null;
                created_at: string;
              }
            | undefined;
          const permission = permissionMap.get(user.id);
          const planPlaybackDays = profile?.organization_id
            ? organizationPlaybackDays.get(profile.organization_id) || 0
            : 0;
          return {
            id: user.id,
            email: user.email,
            contact: typeof user.user_metadata?.contact === "string"
              ? user.user_metadata.contact
              : null,
            displayName: profile?.display_name || null,
            role: profile?.role || "viewer",
            disabled: profile
              ? getAccountStatus(profile) !== "active"
              : false,
            blockedUntil: profile?.blocked_until || null,
            deletedAt: profile?.deleted_at || null,
            deletionReason: profile?.deletion_reason || null,
            organizationId: profile?.organization_id || null,
            createdAt: profile?.created_at || user.created_at,
            deviceIds: (assignments || [])
              .filter((assignment) => assignment.user_id === user.id)
              .map((assignment) => Number(assignment.traccar_device_id)),
            preset: permission?.preset || null,
            permissions: Array.isArray(permission?.permissions)
              ? permission.permissions
              : ROLE_BASE_PERMISSIONS[profile?.role || "viewer"] || [],
            sensitivePermissions: Array.isArray(permission?.sensitive_permissions)
              ? permission.sensitive_permissions
              : [],
            playbackMaxDays: permission?.playback_max_days ?? planPlaybackDays,
          };
        });
      res.json(users);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const body = z
      .object({
        email: z.string().email(),
        password: z.string().min(12).max(128),
        displayName: z.string().trim().min(2).max(100),
        role: z.enum(["owner", "manager"]),
        deviceIds: z.array(z.number().int().positive()).default([]),
        organizationId: z.string().uuid().optional(),
        preset: z.enum(["consulta", "operacional", "completo"]).nullable().optional(),
        permissions: z.array(z.string().min(1)).optional(),
        sensitivePermissions: z.array(z.string().min(1)).optional(),
        playbackMaxDays: z.number().int().min(0).max(365).optional(),
      })
      .safeParse(req.body);

    if (!body.success) return res.status(400).json(body.error.flatten());

    try {
      const appUser = res.locals.appUser;
      if (!canAssignUserRole(appUser.role, body.data.role)) {
        return res.status(403).json({ error: "Não pode atribuir este papel" });
      }
      const organizationId = appUser.role === "owner"
        ? body.data.organizationId || appUser.organizationId
        : body.data.organizationId || null;
      if (!organizationId) {
        return res.status(400).json({ error: "É necessário escolher uma organização" });
      }
      if (!canManageOrganization(appUser, organizationId)) {
        return res.status(403).json({ error: "Acesso negado à organização" });
      }
      const allowedDeviceIds = await getOrganizationDeviceIds(
        organizationId,
        body.data.deviceIds,
      );
      if (body.data.deviceIds.some((deviceId) => !allowedDeviceIds.has(deviceId))) {
        return res.status(403).json({ error: "Um ou mais veículos não pertencem à organização" });
      }
      const organizationAccess = await getOrganizationPlanChain(organizationId);
      if (appUser.role !== "developer" && !organizationAccess.planAssigned) {
        return res.status(403).json({
          error: "Organização sem plano ou suspensa. Contacte o suporte.",
        });
      }
      if (appUser.role === "owner") {
        const quotaError = await checkOrganizationQuota(organizationId, "users");
        if (quotaError) return res.status(403).json({ error: quotaError });
      }

      let permissions = body.data.permissions || [];
      let playbackMaxDays = body.data.playbackMaxDays ?? 0;
      if (body.data.preset) {
        const { data: preset, error: presetError } = await supabaseAdmin
          .from("permission_presets")
          .select("permissions, playback_max_days")
          .eq("code", body.data.preset)
          .maybeSingle();
        if (presetError) throw presetError;
        if (!preset || !Array.isArray(preset.permissions)) {
          throw new Error(`Permission preset ${body.data.preset} is not configured`);
        }
        permissions = preset.permissions.filter(
          (permission): permission is string => typeof permission === "string",
        );
        playbackMaxDays = body.data.playbackMaxDays ??
          (typeof preset.playback_max_days === "number"
            ? preset.playback_max_days
            : 0);
      }

      const { data, error } = await supabaseAdmin.auth.admin.createUser({
        email: body.data.email,
        password: body.data.password,
        email_confirm: true,
        user_metadata: {
          displayName: body.data.displayName,
          role: body.data.role,
        },
      });
      if (error || !data.user) {
        return res.status(400).json({ error: error?.message || "User creation failed" });
      }

      const { error: provisioningError } = await supabaseAdmin.rpc(
        "create_app_user_with_quota",
        {
          target_user_id: data.user.id,
          target_organization_id: organizationId,
          target_role: body.data.role,
          target_display_name: body.data.displayName,
          target_device_ids: body.data.deviceIds,
          target_preset: body.data.preset || null,
          target_permissions: permissions,
          target_sensitive_permissions: body.data.sensitivePermissions || [],
          target_playback_max_days: playbackMaxDays,
          changed_by_user_id: res.locals.authUser.id,
          enforce_owner_quota: shouldEnforceOrganizationQuota(
            res.locals.appUser.role,
          ),
        },
      );
      if (provisioningError) {
        const { error: cleanupError } = await supabaseAdmin.auth.admin.deleteUser(
          data.user.id,
        );
        if (cleanupError) {
          console.error(
            "Auth cleanup failed after user profile provisioning error:",
            cleanupError.message,
          );
          return res.status(500).json({
            error: "O perfil não foi criado e a conta Auth não pôde ser removida",
          });
        }

        const quotaMessage = getOrganizationQuotaErrorMessage(provisioningError);
        if (quotaMessage) return res.status(403).json({ error: quotaMessage });
        throw provisioningError;
      }

      await auditAction(
        "user_created",
        "user",
        data.user.id,
        res.locals.authUser.id,
        {
          role: body.data.role,
          preset: body.data.preset || null,
          assignedDeviceCount: body.data.deviceIds.length,
        },
      );

      res.status(201).json({
        id: data.user.id,
        email: data.user.email,
        displayName: body.data.displayName,
        role: body.data.role,
        deviceIds: body.data.deviceIds,
        organizationId,
        preset: body.data.preset || null,
        permissions,
        sensitivePermissions: body.data.sensitivePermissions || [],
        playbackMaxDays,
      });
    } catch (error) {
      const quotaMessage = getOrganizationQuotaErrorMessage(error);
      if (quotaMessage) return res.status(403).json({ error: quotaMessage });
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.put(
  "/api/access/users/:userId",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    const body = z
      .object({
        displayName: z.string().trim().min(2).max(100).optional(),
        role: z.enum(["owner", "manager", "dispatcher", "viewer"]).optional(),
        disabled: z.boolean().optional(),
        deviceIds: z.array(z.number().int().positive()).optional(),
      })
      .safeParse(req.body);
    if (!parsedUserId.success || !body.success) {
      return res.status(400).json({ error: "Dados de utilizador inválidos" });
    }

    const userId = parsedUserId.data;
    const appUser = res.locals.appUser;
    const targetProfile = await getTargetUserProfile(userId);
    if (!targetProfile) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!canManageUser(appUser, {
      role: targetProfile.role,
      organizationId: targetProfile.organization_id,
    })) {
      return res.status(403).json({ error: "Acesso negado ao utilizador" });
    }
    if (targetProfile.deleted_at) {
      return res.status(409).json({ error: "Restaure a conta antes de a editar" });
    }
    if (body.data.role && !canAssignUserRole(appUser.role, body.data.role)) {
      return res.status(403).json({ error: "Não pode atribuir este papel" });
    }
    if (body.data.deviceIds !== undefined && targetProfile.role !== "developer") {
      if (!targetProfile.organization_id) {
        return res.status(403).json({ error: "O utilizador não pertence a uma organização" });
      }
      const allowedDeviceIds = await getOrganizationDeviceIds(
        targetProfile.organization_id,
        body.data.deviceIds,
      );
      if (body.data.deviceIds.some((deviceId) => !allowedDeviceIds.has(deviceId))) {
        return res.status(403).json({ error: "Um ou mais veículos não pertencem à organização" });
      }
    }
    try {
      const profileUpdate: Record<string, unknown> = {};
      if (body.data.displayName !== undefined) profileUpdate.display_name = body.data.displayName;
      if (body.data.role !== undefined) profileUpdate.role = body.data.role;
      if (body.data.disabled !== undefined) {
        profileUpdate.disabled = body.data.disabled;
        profileUpdate.blocked_until = null;
      }

      if (body.data.disabled !== undefined) {
        await revokeUserSessions(userId, profileUpdate);
      } else if (Object.keys(profileUpdate).length) {
        const { error } = await supabaseAdmin
          .from("app_profiles")
          .update(profileUpdate)
          .eq("user_id", userId);
        if (error) throw error;
      }

      if (body.data.deviceIds !== undefined) {
        const { error: deleteError } = await supabaseAdmin
          .from("user_devices")
          .delete()
          .eq("user_id", userId);
        if (deleteError) throw deleteError;

        if (body.data.deviceIds.length) {
          const { error: insertError } = await supabaseAdmin
            .from("user_devices")
            .insert(
              body.data.deviceIds.map((deviceId) => ({
                user_id: userId,
                traccar_device_id: deviceId,
              })),
            );
          if (insertError) throw insertError;
        }
      }

      await auditAction(
        "user_updated",
        "user",
        userId,
        res.locals.authUser.id,
        body.data,
      );
      if (body.data.disabled === undefined) {
        invalidateLiveClientsForUser(userId, false);
      }
      res.json({ id: userId, ...body.data });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/password",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    const body = z.object({
      password: z.string().min(12).max(128),
    }).safeParse(req.body);
    if (!parsedUserId.success || !body.success) {
      return res.status(400).json({ error: "Password inválida" });
    }

    const userId = parsedUserId.data;
    const appUser = res.locals.appUser;
    const targetProfile = await getTargetUserProfile(userId);
    if (!targetProfile) {
      return res.status(404).json({ error: "Utilizador não encontrado" });
    }
    if (!canManageUser(appUser, {
      role: targetProfile.role,
      organizationId: targetProfile.organization_id,
    })) {
      return res.status(403).json({ error: "Acesso negado ao utilizador" });
    }

    try {
      const { data, error } = await supabaseAdmin.auth.admin.updateUserById(
        userId,
        { password: body.data.password },
      );
      if (error || !data.user) {
        return res.status(400).json({ error: "Não foi possível alterar a password" });
      }
      invalidateLiveClientsForUser(userId, false);
      await auditAction(
        "user_password_updated",
        "user",
        userId,
        res.locals.authUser.id,
        { changedByAdmin: true },
      );
      res.json({ id: userId, passwordUpdated: true });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/recovery-email",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    if (!parsedUserId.success) {
      return res.status(400).json({ error: "Utilizador inválido" });
    }

    const userId = parsedUserId.data;
    const appUser = res.locals.appUser;
    try {
      const { data: targetProfile, error: profileError } = await supabaseAdmin
        .from("app_profiles")
        .select("organization_id, role")
        .eq("user_id", userId)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!targetProfile) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }
      if (!canManageUser(appUser, {
        role: targetProfile.role,
        organizationId: targetProfile.organization_id,
      })) {
        return res.status(403).json({ error: "Acesso negado ao utilizador" });
      }

      const { data: authUser, error: authError } =
        await supabaseAdmin.auth.admin.getUserById(userId);
      if (authError || !authUser.user?.email) {
        return res.status(404).json({ error: "Email do utilizador não encontrado" });
      }

      const options = config.supabasePasswordResetRedirectUrl
        ? { redirectTo: config.supabasePasswordResetRedirectUrl }
        : undefined;
      const { error: recoveryError } =
        await supabaseAdmin.auth.resetPasswordForEmail(
          authUser.user.email,
          options,
        );
      if (recoveryError) {
        return res.status(400).json({ error: "Não foi possível enviar recuperação" });
      }

      await auditAction(
        "user_password_recovery_sent",
        "user",
        userId,
        res.locals.authUser.id,
        { emailSent: true },
      );
      res.json({ id: userId, recoveryEmailSent: true });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/revoke-sessions",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    if (!parsedUserId.success) {
      return res.status(400).json({ error: "Utilizador inválido" });
    }
    const userId = parsedUserId.data;
    const appUser = res.locals.appUser;
    try {
      const { data: targetProfile, error } = await supabaseAdmin
        .from("app_profiles")
        .select("organization_id, role")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      if (!targetProfile) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }
      if (!canManageUser(appUser, {
        role: targetProfile.role,
        organizationId: targetProfile.organization_id,
      })) {
        return res.status(403).json({ error: "Acesso negado ao utilizador" });
      }

      const revokedAt = await revokeUserSessions(userId);
      await auditAction(
        "user_sessions_revoked",
        "user",
        userId,
        res.locals.authUser.id,
        { accessTokensRevokedAt: revokedAt },
      );
      res.json({
        id: userId,
        accessTokensRevokedAt: revokedAt,
        message: "Sessões atuais da aplicação foram invalidadas; o utilizador terá de iniciar sessão novamente.",
      });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/block",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    const body = z.object({
      durationDays: z.number().int().min(1).max(365).nullable(),
    }).safeParse(req.body);
    if (!parsedUserId.success || !body.success) {
      return res.status(400).json({ error: "Utilizador ou duração inválida" });
    }

    const userId = parsedUserId.data;
    const appUser = res.locals.appUser;
    try {
      const targetProfile = await getTargetUserProfile(userId);
      if (!targetProfile) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }
      if (!canManageAccountLifecycle(
        appUser,
        res.locals.authUser.id,
        userId,
        { role: targetProfile.role, organizationId: targetProfile.organization_id },
      )) {
        return res.status(403).json({ error: "Acesso negado a esta conta" });
      }
      if (getAccountStatus(targetProfile) === "deleted") {
        return res.status(409).json({ error: "Não é possível bloquear uma conta eliminada" });
      }
      if (getAccountStatus(targetProfile) === "blocked") {
        return res.status(409).json({ error: "A conta já está bloqueada" });
      }

      const blockedUntil = getBlockedUntil(body.data.durationDays);
      const blockedAt = await revokeUserSessions(userId, {
        disabled: true,
        blocked_until: blockedUntil,
      });
      await auditAction(
        "user_blocked",
        "user",
        userId,
        res.locals.authUser.id,
        { blockedAt, blockedUntil, durationDays: body.data.durationDays },
      );
      res.json({ id: userId, blockedAt, blockedUntil });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/unblock",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    if (!parsedUserId.success) {
      return res.status(400).json({ error: "Utilizador inválido" });
    }

    const userId = parsedUserId.data;
    const appUser = res.locals.appUser;
    try {
      const targetProfile = await getTargetUserProfile(userId);
      if (!targetProfile) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }
      if (!canManageAccountLifecycle(
        appUser,
        res.locals.authUser.id,
        userId,
        { role: targetProfile.role, organizationId: targetProfile.organization_id },
      )) {
        return res.status(403).json({ error: "Acesso negado a esta conta" });
      }
      if (getAccountStatus(targetProfile) === "deleted") {
        return res.status(409).json({ error: "Restaure a conta eliminada pelo fluxo próprio" });
      }
      if (getAccountStatus(targetProfile) !== "blocked") {
        return res.status(409).json({ error: "A conta não está bloqueada" });
      }

      const unblockedAt = await revokeUserSessions(userId, {
        disabled: false,
        blocked_until: null,
      });
      await auditAction(
        "user_unblocked",
        "user",
        userId,
        res.locals.authUser.id,
        { unblockedAt },
      );
      res.json({ id: userId, unblockedAt });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/delete",
  requireUser,
  requireRole("developer"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    const body = z.object({
      reason: z.string().trim().min(3).max(500),
    }).safeParse(req.body);
    if (!parsedUserId.success || !body.success) {
      return res.status(400).json({ error: "Utilizador ou motivo inválido" });
    }

    const userId = parsedUserId.data;
    try {
      const targetProfile = await getTargetUserProfile(userId);
      if (!targetProfile) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }
      if (!canManageAccountLifecycle(
        res.locals.appUser,
        res.locals.authUser.id,
        userId,
        { role: targetProfile.role, organizationId: targetProfile.organization_id },
      )) {
        return res.status(403).json({ error: "Acesso negado a esta conta" });
      }
      if (getAccountStatus(targetProfile) === "deleted") {
        return res.status(409).json({ error: "A conta já está eliminada" });
      }

      const deletedAt = new Date().toISOString();
      await revokeUserSessions(userId, {
        disabled: true,
        blocked_until: null,
        deleted_at: deletedAt,
        deleted_by: res.locals.authUser.id,
        deletion_reason: body.data.reason,
      });
      await auditAction(
        "user_deleted",
        "user",
        userId,
        res.locals.authUser.id,
        { deletedAt, reason: body.data.reason },
      );
      res.json({ id: userId, deletedAt, reason: body.data.reason });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

app.post(
  "/api/access/users/:userId/restore",
  requireUser,
  requireRole("developer"),
  requirePermission("users.manage"),
  async (req, res) => {
    const parsedUserId = z.string().uuid().safeParse(req.params.userId);
    if (!parsedUserId.success) {
      return res.status(400).json({ error: "Utilizador inválido" });
    }

    const userId = parsedUserId.data;
    try {
      const targetProfile = await getTargetUserProfile(userId);
      if (!targetProfile) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }
      if (!canManageAccountLifecycle(
        res.locals.appUser,
        res.locals.authUser.id,
        userId,
        { role: targetProfile.role, organizationId: targetProfile.organization_id },
      )) {
        return res.status(403).json({ error: "Acesso negado a esta conta" });
      }
      if (getAccountStatus(targetProfile) !== "deleted") {
        return res.status(409).json({ error: "A conta não está eliminada" });
      }

      const restoredAt = await revokeUserSessions(userId, {
        disabled: false,
        blocked_until: null,
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
      });
      await auditAction(
        "user_restored",
        "user",
        userId,
        res.locals.authUser.id,
        { restoredAt },
      );
      res.json({ id: userId, restoredAt });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  },
);

const socketUrl = `${config.traccarUrl.replace(/^http/, "ws")}/api/socket`;

app.listen(config.port, "0.0.0.0", () => {
  console.log(`Fleet API listening on port ${config.port}`);
});

void processNotificationDeliveries();
setInterval(() => {
  void processNotificationDeliveries();
}, 15_000);

void connectTraccarSocket(traccar, socketUrl, async (message) => {
  broadcastLive(message as LiveMessage);
  if (message.events?.length) {
    await alertStore.createFromEvents(message.events);
    await createNotifications(message.events);
  }
}).catch((error) => {
  console.error(
    "Traccar WebSocket unavailable; REST API remains active:",
    error.message,
  );
});
