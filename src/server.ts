import express from "express";
import helmet from "helmet";
import { z } from "zod";
import { config } from "./config.js";
import { createCorsMiddleware } from "./cors.js";
import { requirePermission, requireRole, requireUser, type AppUser } from "./auth.js";
import { getTrustProxySetting } from "./rate-limit.js";
import {
  canManageOrganization,
  canViewDevice,
  filterAllowedDevices,
  getPlaybackRangeError,
  ROLE_BASE_PERMISSIONS,
} from "./permissions.js";
import {
  getOrganizationPlanAccess,
  getOrganizationSubtreeIds,
  isWithinOrganizationLimit,
  type OrganizationPlanChainRow,
  type OrganizationTreeRow,
} from "./organization-plans.js";
import { getEngineStopSafetyError } from "./commands.js";
import { AlertStoreError } from "./alert-status.js";
import {
  buildAuditVisibilityFilter,
  createAuditHandler,
} from "./audit-routes.js";
import { TraccarClient } from "./traccar/client.js";
import {
  createGeofenceCreateHandler,
  createGeofenceDeleteHandler,
  createGeofenceDeviceAssignmentHandler,
} from "./geofence-routes.js";
import {
  createVehicleGroupHandlers,
  type VehicleGroupRecord,
} from "./vehicle-group-routes.js";
import {
  getGeofencesForUser,
} from "./geofences.js";
import { connectTraccarSocket } from "./traccar/socket.js";
import { createAlertStore } from "./supabase/alerts.js";
import type { LiveMessage } from "./types.js";
import {
  addLiveClient,
  broadcastLive,
  invalidateLiveClientsForOrganizations,
  invalidateLiveClientsForUser,
  removeLiveClient,
} from "./live.js";
import { createClient } from "@supabase/supabase-js";
import {
  sendNotificationWebhooks,
  type NotificationEvent,
} from "./notifications.js";
import { getNotificationDeliveryFailureUpdate } from "./notification-delivery.js";
import {
  positionQuerySchema,
  reportRangeQuerySchema,
  summaryQuerySchema,
} from "./report-queries.js";
import {
  speedLimitKmhUpdateSchema,
  toVehicleSpeedLimitApiResponse,
  toVehicleSpeedLimitMetadata,
  withTraccarSpeedLimit,
} from "./speed-limits.js";
import { createSelfServiceAccountHandlers } from "./self-service-account-routes.js";
import { getSessionClaims } from "./session-revocation.js";
import { createUserOverviewHandler } from "./user-overview-routes.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", getTrustProxySetting(process.env.TRUST_PROXY));
app.use(helmet());
app.use(express.json({ limit: "1mb" }));
app.use(createCorsMiddleware(config.corsOrigins));

const traccar = new TraccarClient(
  config.traccarUrl,
  config.traccarEmail,
  config.traccarPassword,
);
const alertStore = createAlertStore();
const supabaseAdmin = createClient(
  config.supabaseUrl,
  config.supabaseServiceRoleKey,
);

async function updateAuthenticatedAuthProfile(
  accessToken: string,
  changes: {
    email?: string;
    data?: Record<string, unknown>;
  },
) {
  const response = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    method: "PUT",
    headers: {
      apikey: config.supabaseAnonKey,
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(changes),
  });
  if (!response.ok) {
    throw new Error("Supabase profile update failed");
  }
  return response.json() as Promise<{ new_email?: string }>;
}

async function verifyCurrentPassword(email: string, password: string) {
  const response = await fetch(
    `${config.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: config.supabaseAnonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password }),
    },
  );
  if (!response.ok) return false;

  const session = await response.json() as { access_token?: string };
  if (session.access_token) {
    const logoutResponse = await fetch(`${config.supabaseUrl}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: {
        apikey: config.supabaseAnonKey,
        Authorization: `Bearer ${session.access_token}`,
      },
    });
    if (!logoutResponse.ok) {
      throw new Error("Could not close password verification session");
    }
  }
  return true;
}

async function revokeOwnSessions(
  userId: string,
  accessToken: string,
  keepCurrent: boolean,
) {
  const claims = getSessionClaims(accessToken);
  if (keepCurrent && !claims?.sessionId) {
    throw new Error("Current application session is not identifiable");
  }

  const revokedAtMs = keepCurrent && claims
    ? claims.issuedAt * 1000 - 1
    : Date.now();
  const revokedAt = new Date(revokedAtMs).toISOString();
  const { error: updateError } = await supabaseAdmin
    .from("app_profiles")
    .update({ session_revoked_at: revokedAt })
    .eq("user_id", userId);
  if (updateError) throw updateError;

  let sessionsQuery = supabaseAdmin
    .from("app_sessions")
    .update({ revoked_at: new Date(Date.now()).toISOString() })
    .eq("user_id", userId)
    .is("revoked_at", null);
  if (keepCurrent && claims?.sessionId) {
    sessionsQuery = sessionsQuery.neq("id", claims.sessionId);
  }
  const { error: sessionsError } = await sessionsQuery;
  if (sessionsError) throw sessionsError;

  invalidateLiveClientsForUser(
    userId,
    true,
    keepCurrent ? claims?.sessionId : null,
  );
  return { revokedAt, keptCurrent: keepCurrent };
}

type TraccarGeofence = { id: number; [key: string]: unknown };

async function getGeofenceDeviceIds(appUser: AppUser): Promise<number[] | undefined> {
  if (appUser.role === "developer") return undefined;

  if (appUser.role === "owner") {
    if (!appUser.organizationId) return [];

    const { data: tree, error: treeError } = await supabaseAdmin.rpc(
      "get_organization_tree",
      { root_organization_id: appUser.organizationId },
    );
    if (treeError) throw treeError;

    const treeRows = (tree || []) as OrganizationTreeRow[];
    if (treeRows.some((row) => row.depth_limit_exceeded)) {
      throw new Error("Organization hierarchy exceeds the supported depth");
    }
    const organizationIds = getOrganizationSubtreeIds(
      appUser.organizationId,
      treeRows,
    );
    const ids = organizationIds.join(",");
    const { data: vehicles, error } = await supabaseAdmin
      .from("fleet_vehicles")
      .select("traccar_device_id")
      .or(
        `organization_id.in.(${ids}),customer_organization_id.in.(${ids})`,
      )
      .is("deleted_at", null);
    if (error) throw error;

    return [...new Set((vehicles || [])
      .map((vehicle) => Number(vehicle.traccar_device_id))
      .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0))];
  }

  const deviceIds = [...new Set(appUser.deviceIds)]
    .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0);
  if (!deviceIds.length) return [];

  const { data: vehicles, error } = await supabaseAdmin
    .from("fleet_vehicles")
    .select("traccar_device_id, deleted_at")
    .in("traccar_device_id", deviceIds);
  if (error) throw error;

  const deletedDeviceIds = new Set((vehicles || [])
    .filter((vehicle) => Boolean(vehicle.deleted_at))
    .map((vehicle) => Number(vehicle.traccar_device_id)));
  return deviceIds.filter((deviceId) => !deletedDeviceIds.has(deviceId));
}

async function getVisibleGeofences(appUser: AppUser): Promise<TraccarGeofence[]> {
  const deviceIds = await getGeofenceDeviceIds(appUser);
  return getGeofencesForUser<TraccarGeofence>(
    appUser.role,
    deviceIds || [],
    (query) => traccar.get<TraccarGeofence[]>("/api/geofences", query),
  );
}

async function getOrganizationTreeIds(rootOrganizationId: string): Promise<string[]> {
  const { data: tree, error } = await supabaseAdmin.rpc(
    "get_organization_tree",
    { root_organization_id: rootOrganizationId },
  );
  if (error) throw error;

  const treeRows = (tree || []) as OrganizationTreeRow[];
  if (treeRows.some((row) => row.depth_limit_exceeded)) {
    throw new Error("Organization hierarchy exceeds the supported depth");
  }
  if (!treeRows.some((row) => row.organization_id === rootOrganizationId)) {
    return [];
  }
  return getOrganizationSubtreeIds(rootOrganizationId, treeRows);
}

async function getAuditOwnerOrganizationIds(organizationId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin.rpc(
    "get_organization_tree",
    { root_organization_id: organizationId },
  );
  if (error) throw error;
  const treeRows = (data || []) as OrganizationTreeRow[];
  if (
    treeRows.some((row) => row.depth_limit_exceeded) ||
    !treeRows.some((row) => row.organization_id === organizationId)
  ) {
    throw new Error("Hierarquia da organização inválida para consulta de auditoria.");
  }
  return getOrganizationSubtreeIds(organizationId, treeRows);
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
  organizationId?: string | null,
) {
  let auditOrganizationId = organizationId;
  if (organizationId === undefined) {
    const { data: actorProfile, error: profileError } = await supabaseAdmin
      .from("app_profiles")
      .select("organization_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (profileError) {
      console.error("Audit actor organization lookup failed:", profileError.message);
    }
    auditOrganizationId = actorProfile?.organization_id || null;
  }

  const { error } = await supabaseAdmin
    .from("action_audit")
    .insert({
      action,
      entity_type: entityType,
      entity_id: entityId === null ? null : String(entityId),
      user_id: userId,
      organization_id: auditOrganizationId || null,
      details,
    });
  if (error) console.error("Audit write failed:", error.message);
}

async function getOrganizationGroupDeviceIds(
  organizationIds: string[],
  deviceIds: number[],
): Promise<number[]> {
  if (!organizationIds.length || !deviceIds.length) return [];
  const ids = organizationIds.join(",");
  const { data, error } = await supabaseAdmin
    .from("fleet_vehicles")
    .select("traccar_device_id")
    .or(
      `organization_id.in.(${ids}),customer_organization_id.in.(${ids})`,
    )
    .in("traccar_device_id", deviceIds)
    .is("deleted_at", null);
  if (error) throw error;
  return [...new Set((data || [])
    .map((vehicle) => Number(vehicle.traccar_device_id))
    .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0))];
}

const vehicleGroupHandlers = createVehicleGroupHandlers({
  store: {
    async list(organizationIds, organizationId) {
      let query = supabaseAdmin
        .from("vehicle_groups")
        .select("*, vehicle_group_members(traccar_device_id, group_id)")
        .order("name", { ascending: true });
      if (organizationIds !== null) {
        if (!organizationIds.length) return [];
        query = query.in("organization_id", organizationIds);
      }
      if (organizationId) query = query.eq("organization_id", organizationId);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as VehicleGroupRecord[];
    },
    async get(groupId) {
      const { data, error } = await supabaseAdmin
        .from("vehicle_groups")
        .select("*, vehicle_group_members(traccar_device_id, group_id)")
        .eq("id", groupId)
        .maybeSingle();
      if (error) throw error;
      return data as VehicleGroupRecord | null;
    },
    async findMembers(deviceIds) {
      if (!deviceIds.length) return [];
      const { data, error } = await supabaseAdmin
        .from("vehicle_group_members")
        .select("traccar_device_id, group_id")
        .in("traccar_device_id", deviceIds);
      if (error) throw error;
      return (data || []).map((member) => ({
        traccar_device_id: Number(member.traccar_device_id),
        group_id: String(member.group_id),
      }));
    },
    async create(input) {
      const { data, error } = await supabaseAdmin
        .from("vehicle_groups")
        .insert(input)
        .select("*")
        .single();
      if (error) throw error;
      return data as VehicleGroupRecord;
    },
    async addMembers(groupId, organizationId, deviceIds) {
      const { error } = await supabaseAdmin
        .from("vehicle_group_members")
        .insert(deviceIds.map((deviceId) => ({
          organization_id: organizationId,
          group_id: groupId,
          traccar_device_id: deviceId,
        })));
      if (error) throw error;
    },
    async removeMembers(groupId, deviceIds) {
      if (!deviceIds.length) return;
      const { error } = await supabaseAdmin
        .from("vehicle_group_members")
        .delete()
        .eq("group_id", groupId)
        .in("traccar_device_id", deviceIds);
      if (error) throw error;
    },
    async delete(groupId) {
      const { error } = await supabaseAdmin
        .from("vehicle_groups")
        .delete()
        .eq("id", groupId);
      if (error) throw error;
    },
    async update(groupId, values) {
      const { data, error } = await supabaseAdmin
        .from("vehicle_groups")
        .update(values)
        .eq("id", groupId)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return data as VehicleGroupRecord | null;
    },
  },
  async getOrganizationScope(appUser) {
    if (appUser.role === "developer") return null;
    if (!appUser.organizationId) return [];
    return getOrganizationTreeIds(appUser.organizationId);
  },
  getOrganizationTree: getOrganizationTreeIds,
  getOrganizationDeviceIds: getOrganizationGroupDeviceIds,
  async getAccessibleDeviceIds(appUser, organizationIds, deviceIds) {
    if (appUser.role === "developer") return deviceIds;
    if (!organizationIds?.length || !deviceIds.length) return [];

    const organizationDeviceIds = new Set(
      await getOrganizationGroupDeviceIds(organizationIds, deviceIds),
    );
    const userDeviceIds = new Set(await getGeofenceDeviceIds(appUser) || []);
    return deviceIds.filter((deviceId) =>
      organizationDeviceIds.has(deviceId) && userDeviceIds.has(deviceId),
    );
  },
  auditAction,
});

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
      const { data: targetProfile, error } = await supabaseAdmin
        .from("app_profiles")
        .select("organization_id")
        .eq("user_id", userId.data)
        .maybeSingle();
      if (error) throw error;
      if (!targetProfile ||
          targetProfile.organization_id !== appUser.organizationId) {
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

      if (appUser.role === "owner" && appUser.organizationId) {
        const { data: tree, error: treeError } = await supabaseAdmin.rpc(
          "get_organization_tree",
          { root_organization_id: appUser.organizationId },
        );
        if (treeError) throw treeError;
        const organizationIds = (tree || []).map((row: { organization_id: string }) =>
          row.organization_id,
        );
        if (!organizationIds.length) return res.json([]);
        query = query.in("id", organizationIds);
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
        "create_organization_with_plan",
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
        },
      );
      if (error) throw error;
      const organization = Array.isArray(data) ? data[0] : data;
      res.status(201).json({ ...organization, planId, planCode });
    } catch (error) {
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

app.get(
  "/api/groups",
  requireUser,
  requireRole("developer", "owner", "manager", "dispatcher"),
  requirePermission("groups.view"),
  vehicleGroupHandlers.list,
);

app.get(
  "/api/groups/:groupId",
  requireUser,
  requireRole("developer", "owner", "manager", "dispatcher"),
  requirePermission("groups.view"),
  vehicleGroupHandlers.get,
);

app.post(
  "/api/groups",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.create"),
  vehicleGroupHandlers.create,
);

app.put(
  "/api/groups/:groupId",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.edit"),
  vehicleGroupHandlers.update,
);

app.put(
  "/api/groups/:groupId/devices",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("groups.manage"),
  vehicleGroupHandlers.replaceDevices,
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
        .select("traccar_device_id, organization_id")
        .eq("traccar_device_id", deviceId.data)
        .maybeSingle();
      if (vehicleError) throw vehicleError;
      if (!vehicle) return res.status(404).json({ error: "Veículo não encontrado" });

      await supabaseAdmin
        .from("vehicle_assignment_history")
        .update({
          ended_at: new Date().toISOString(),
        })
        .eq("traccar_device_id", deviceId.data)
        .is("ended_at", null);

      const { error: updateError } = await supabaseAdmin
        .from("fleet_vehicles")
        .update({
          organization_id: body.data.organizationId,
          customer_organization_id: body.data.organizationId,
          updated_at: new Date().toISOString(),
        })
        .eq("traccar_device_id", deviceId.data);
      if (updateError) throw updateError;

      const { error: historyError } = await supabaseAdmin
        .from("vehicle_assignment_history")
        .insert({
          traccar_device_id: deviceId.data,
          previous_organization_id: vehicle.organization_id || null,
          current_organization_id: body.data.organizationId,
          previous_responsible_user_id: null,
          current_responsible_user_id: body.data.responsibleUserId || null,
          changed_by: res.locals.authUser.id,
          reason: body.data.reason || null,
        });
      if (historyError) throw historyError;

      await auditAction(
        "vehicle_assigned",
        "vehicle",
        deviceId.data,
        res.locals.authUser.id,
        body.data,
      );
      res.status(204).send();
    } catch (error) {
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

app.get("/api/devices", requireUser, requirePermission("vehicles.view"), async (_req, res) => {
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
      allowedDevices.map((device) => {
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
          ...toVehicleSpeedLimitApiResponse(metadata),
          organizationId: metadata?.organization_id || null,
          customerOrganizationId: metadata?.customer_organization_id || null,
          chassis: canViewChassis ? metadata?.chassis || null : null,
          simPhone: canViewSim ? metadata?.sim_phone || null : null,
          registrationStatus: metadata?.registration_status || "active",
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
      plate: z.string().trim().max(30).optional(),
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
  if (organizationId && !canManageOrganization(appUser, organizationId)) {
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
      },
    );

    const { error } = await supabaseAdmin
      .from("fleet_vehicles")
      .insert({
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
      });
    if (error) throw error;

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
    res.status(500).json({ error: (error as Error).message });
  }
});

app.put("/api/devices/:deviceId", requireUser, requireRole("developer", "owner"), requirePermission("vehicles.edit"), async (req, res) => {
  const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
  const body = z
    .object({
      name: z.string().trim().min(2).max(100).optional(),
      plate: z.string().trim().max(30).optional(),
      brand: z.string().trim().max(50).optional(),
      model: z.string().trim().max(50).optional(),
      year: z.coerce.number().int().min(1900).max(2100).optional(),
      vehicleType: z.string().trim().max(50).optional(),
      imei: z.string().trim().min(8).max(30).optional(),
      ownerName: z.string().trim().max(100).optional(),
      color: z.string().trim().max(30).optional(),
      photoUrl: z.string().trim().url().optional().or(z.literal("")).optional(),
      ...speedLimitKmhUpdateSchema.shape,
      organizationId: z.string().uuid().optional(),
      customerOrganizationId: z.string().uuid().optional(),
      chassis: z.string().trim().max(100).optional(),
      simPhone: z.string().trim().max(50).optional(),
      registrationStatus: z.enum(["active", "inactive", "suspended"]).optional(),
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
  if (organizationId && !canManageOrganization(appUser, organizationId)) {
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
    const traccarDevice = await traccar.get<{
      id: number;
      name: string;
      uniqueId: string;
      category?: string;
      attributes?: Record<string, unknown> | null;
      [key: string]: unknown;
    }>(`/api/devices/${id}`);
    let traccarUpdate = {
      ...traccarDevice,
      name: body.data.name ?? traccarDevice.name,
      uniqueId: body.data.imei ?? traccarDevice.uniqueId,
      category: body.data.vehicleType ?? traccarDevice.category,
    };
    if (body.data.speedLimitKmh !== undefined) {
      traccarUpdate = withTraccarSpeedLimit(
        traccarUpdate,
        body.data.speedLimitKmh,
      );
    }
    await traccar.put(`/api/devices/${id}`, traccarUpdate);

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
    if (body.data.speedLimitKmh !== undefined) {
      Object.assign(
        metadataUpdate,
        toVehicleSpeedLimitMetadata(body.data.speedLimitKmh),
      );
    }
    if (body.data.organizationId !== undefined || appUser.role === "owner") {
      metadataUpdate.organization_id = organizationId;
    }
    if (body.data.customerOrganizationId !== undefined) metadataUpdate.customer_organization_id = body.data.customerOrganizationId;
    if (body.data.chassis !== undefined) metadataUpdate.chassis = body.data.chassis || null;
    if (body.data.simPhone !== undefined) metadataUpdate.sim_phone = body.data.simPhone || null;
    if (body.data.registrationStatus !== undefined) metadataUpdate.registration_status = body.data.registrationStatus;
    metadataUpdate.updated_at = new Date().toISOString();

    const { error } = await supabaseAdmin
      .from("fleet_vehicles")
      .upsert({ traccar_device_id: id, name: traccarUpdate.name, ...metadataUpdate });
    if (error) throw error;

    await auditAction(
      "vehicle_updated",
      "vehicle",
      id,
      res.locals.authUser.id,
      { changedFields: Object.keys(body.data) },
    );
    res.json({ id, ...body.data, name: traccarUpdate.name, uniqueId: traccarUpdate.uniqueId });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.delete("/api/devices/:deviceId", requireUser, requireRole("developer", "owner"), requirePermission("vehicles.edit"), async (req, res) => {
  const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
  if (!deviceId.success) return res.status(400).json({ error: "Veículo inválido" });

  try {
    const id = deviceId.data;
    await traccar.delete(`/api/devices/${id}`);
    await supabaseAdmin.from("fleet_vehicles").delete().eq("traccar_device_id", id);
    await supabaseAdmin.from("user_devices").delete().eq("traccar_device_id", id);

    await auditAction(
      "vehicle_deleted",
      "vehicle",
      id,
      res.locals.authUser.id,
    );
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

app.get("/api/geofences", requireUser, requireRole("developer", "owner", "manager"), requirePermission("geofences.view"), async (_req, res) => {
  try {
    res.json(await getVisibleGeofences(res.locals.appUser as AppUser));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.post(
  "/api/geofences",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("geofences.create"),
  createGeofenceCreateHandler({
    traccar,
    getGeofenceDeviceIds,
    auditAction,
  }),
);

app.delete(
  "/api/geofences/:geofenceId",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("geofences.delete"),
  createGeofenceDeleteHandler({
    traccar,
    getVisibleGeofences,
    auditAction,
  }),
);

app.post(
  "/api/geofences/:geofenceId/devices",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("geofences.edit"),
  createGeofenceDeviceAssignmentHandler({
    traccar,
    getVisibleGeofences,
    getGeofenceDeviceIds,
    auditAction,
  }),
);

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
    })
    .safeParse(req.body);
  if (!deviceId.success || !body.success) {
    return res.status(400).json({ error: "Comando ou confirmação inválidos" });
  }

  try {
    if (body.data.type === "engineStop") {
      const now = new Date();
      const positions = await traccar.get<Array<{
        fixTime?: string;
        speed?: number;
        attributes?: Record<string, unknown>;
      }>>("/api/positions", {
        deviceId: deviceId.data,
        from: new Date(now.getTime() - 10 * 60 * 1000).toISOString(),
        to: now.toISOString(),
      });
      const latestPosition = positions
        .filter((position) => Number.isFinite(Date.parse(position.fixTime || "")))
        .sort((a, b) => Date.parse(b.fixTime || "") - Date.parse(a.fixTime || ""))[0] || null;
      const safetyError = getEngineStopSafetyError(latestPosition, now.getTime());
      if (safetyError) return res.status(409).json({ error: safetyError });
    }

    const command = await traccar.post<{ id?: number } & Record<string, unknown>>(
      "/api/commands/send",
      {
        deviceId: deviceId.data,
        type: body.data.type,
        attributes: {},
      },
    );
    await auditAction(
      body.data.type === "engineStop"
        ? "remote_engine_stop"
        : "remote_engine_resume",
      "vehicle",
      deviceId.data,
      res.locals.authUser.id,
      { confirmed: true },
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
    if (appUser.role === "developer" || appUser.role === "owner") {
      return res.json(positions);
    }
    res.json(
      positions.filter((position) => appUser.deviceIds.includes(position.deviceId)),
    );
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
  if (!canViewDevice(res.locals.appUser, parsed.data.deviceId)) {
    return res.status(403).json({ error: "Acesso negado ao veículo" });
  }
  try {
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
  if (!canViewDevice(res.locals.appUser, parsed.data.deviceId)) {
    return res.status(403).json({ error: "Acesso negado ao veículo" });
  }
  try {
    res.json(await traccar.get("/api/events", parsed.data));
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.get("/api/reports/trips", requireUser, requirePermission("trips.view"), async (req, res) => {
  const parsed = reportRangeQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const playbackError = getPlaybackRangeError(
    res.locals.appUser,
    parsed.data.from,
    parsed.data.to,
  );
  if (playbackError) return res.status(403).json({ error: playbackError });
  if (!canViewDevice(res.locals.appUser, parsed.data.deviceId)) {
    return res.status(403).json({ error: "Acesso negado ao veículo" });
  }
  try {
    const key = reportCacheKey("/api/reports/trips", parsed.data);
    const cached = getCachedReport(key);
    if (cached !== undefined) {
      res.setHeader("Cache-Control", "private, max-age=15");
      return res.json(cached);
    }
    const value = await traccar.get("/api/reports/trips", parsed.data);
    setCachedReport(key, value);
    res.setHeader("Cache-Control", "private, max-age=15");
    res.json(value);
  } catch (error) {
    res.status(502).json({ error: (error as Error).message });
  }
});

app.get("/api/reports/stops", requireUser, requirePermission("trips.view"), async (req, res) => {
  const parsed = reportRangeQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const playbackError = getPlaybackRangeError(
    res.locals.appUser,
    parsed.data.from,
    parsed.data.to,
  );
  if (playbackError) return res.status(403).json({ error: playbackError });
  if (!canViewDevice(res.locals.appUser, parsed.data.deviceId)) {
    return res.status(403).json({ error: "Acesso negado ao veículo" });
  }
  try {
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
  if (!canViewDevice(res.locals.appUser, parsed.data.deviceId)) {
    return res.status(403).json({ error: "Acesso negado ao veículo" });
  }
  try {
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
    res.json(await alertStore.list(deviceIds));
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

app.get(
  "/api/audit",
  requireUser,
  requireRole("developer", "owner", "manager", "dispatcher"),
  requirePermission("audit.view"),
  createAuditHandler({
    getOwnerOrganizationIds: getAuditOwnerOrganizationIds,
    getAlertEventIds: async (deviceIds) => {
      const eventIds = new Set<number>();
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabaseAdmin
          .from("alerts")
          .select("event_id")
          .in("device_id", deviceIds)
          .order("event_id", { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        const rows = data || [];
        for (const row of rows) {
          const eventId = Number(row.event_id);
          if (Number.isSafeInteger(eventId) && eventId > 0) {
            eventIds.add(eventId);
          }
        }
        if (rows.length < pageSize) break;
      }
      return [...eventIds];
    },
    listAuditPage: async (scope, filters, offset) => {
      let query = supabaseAdmin
        .from("action_audit")
        .select(
          "id, action, entity_type, entity_id, user_id, details, created_at, organization_id",
          { count: "exact" },
        );
      if (scope.kind !== "global") {
        query = query.or(buildAuditVisibilityFilter(scope));
      }
      if (filters.from) query = query.gte("created_at", filters.from);
      if (filters.to) query = query.lte("created_at", filters.to);
      if (filters.entity) query = query.eq("entity_type", filters.entity);
      const { data, error, count } = await query
        .order("created_at", { ascending: false })
        .range(offset, offset + filters.pageSize - 1);
      if (error) throw error;
      return { rows: data || [], count: count || 0 };
    },
    getActorDisplayNames: async (userIds) => {
      const { data, error } = await supabaseAdmin
        .from("app_profiles")
        .select("user_id, display_name")
        .in("user_id", userIds);
      if (error) throw error;
      return new Map(
        (data || [])
          .filter((profile) => typeof profile.display_name === "string")
          .map((profile) => [profile.user_id, profile.display_name as string]),
      );
    },
  }),
);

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
    res.json(data || []);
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
    if (!canViewDevice(appUser, deviceId)) {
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
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  res.write(": connected\n\n");

  const authorization = req.headers.authorization;
  const claims = authorization?.startsWith("Bearer ")
    ? getSessionClaims(authorization.slice("Bearer ".length))
    : null;
  addLiveClient(res, res.locals.appUser, claims?.sessionId || null);
  req.on("close", () => removeLiveClient(res));
});

app.get(
  "/api/access/me",
  requireUser,
  async (_req, res) => {
    res.json(res.locals.appUser);
  },
);

const selfServiceAccountHandlers = createSelfServiceAccountHandlers({
  async updateProfile(appUser, authUser, accessToken, update) {
    const metadata = { ...(authUser.user_metadata || {}) };
    if (update.contact !== undefined) metadata.contact = update.contact;
    if (update.whatsapp !== undefined) metadata.whatsapp = update.whatsapp;

    const emailChanged = Boolean(
      update.email &&
      update.email.toLowerCase() !== (authUser.email || "").toLowerCase(),
    );
    if (emailChanged || update.contact !== undefined || update.whatsapp !== undefined) {
      await updateAuthenticatedAuthProfile(accessToken, {
        ...(emailChanged ? { email: update.email } : {}),
        data: metadata,
      });
    }
    if (update.displayName !== undefined) {
      const { error } = await supabaseAdmin
        .from("app_profiles")
        .update({ display_name: update.displayName })
        .eq("user_id", appUser.id);
      if (error) throw error;
    }

    return {
      id: appUser.id,
      displayName: update.displayName ?? appUser.displayName,
      email: authUser.email || null,
      contact: update.contact !== undefined
        ? update.contact
        : typeof metadata.contact === "string"
          ? metadata.contact
          : null,
      whatsapp: update.whatsapp !== undefined
        ? update.whatsapp
        : typeof metadata.whatsapp === "string"
          ? metadata.whatsapp
          : null,
      emailVerificationRequired: emailChanged,
    };
  },
  verifyCurrentPassword,
  async updatePassword(userId, newPassword) {
    const { data, error } = await supabaseAdmin.auth.admin.updateUserById(
      userId,
      { password: newPassword },
    );
    if (error || !data.user) {
      throw new Error("Supabase password update failed");
    }
  },
  revokeSessions: revokeOwnSessions,
  auditAction,
});

app.get(
  "/api/access/me/profile",
  requireUser,
  selfServiceAccountHandlers.get,
);

app.put(
  "/api/access/me/profile",
  requireUser,
  selfServiceAccountHandlers.update,
);

app.post(
  "/api/access/me/password",
  requireUser,
  selfServiceAccountHandlers.changePassword,
);

app.post(
  "/api/access/me/revoke-sessions",
  requireUser,
  selfServiceAccountHandlers.revoke,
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
            .select("user_id, role, display_name, disabled, organization_id, created_at"),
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
      const organizationIds = Array.from(new Set(
        (profiles || [])
          .filter((profile) =>
            appUser.role === "developer" ||
            profile.organization_id === appUser.organizationId,
          )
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
          return Boolean(profile) &&
            profile?.organization_id === appUser.organizationId &&
            profile?.role !== "developer";
        })
        .map((user) => {
          const profile = profileMap.get(user.id) as
            | {
                role: string;
                display_name: string | null;
                disabled: boolean;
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
            displayName: profile?.display_name || null,
            role: profile?.role || "viewer",
            disabled: profile?.disabled || false,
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

app.get(
  "/api/access/users/:userId/overview",
  requireUser,
  requireRole("developer", "owner"),
  requirePermission("users.manage"),
  createUserOverviewHandler({
    supabase: supabaseAdmin,
    getOwnerOrganizationIds: getAuditOwnerOrganizationIds,
    getOrganizationDeviceIds: getOrganizationGroupDeviceIds,
    getDevices: () => traccar.get<Array<{ id: number; name: string }>>("/api/devices"),
  }),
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
        role: z.enum(["owner", "manager", "dispatcher", "viewer"]),
        deviceIds: z.array(z.number().int().positive()).default([]),
        organizationId: z.string().uuid().optional(),
      })
      .safeParse(req.body);

    if (!body.success) return res.status(400).json(body.error.flatten());

    try {
      const appUser = res.locals.appUser;
      const organizationId = appUser.role === "owner"
        ? appUser.organizationId
        : body.data.organizationId || null;
      if (!organizationId) {
        return res.status(400).json({ error: "É necessário escolher uma organização" });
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

      const profile = await supabaseAdmin
        .from("app_profiles")
        .insert({
          user_id: data.user.id,
          role: body.data.role,
          display_name: body.data.displayName,
          disabled: false,
          organization_id: organizationId,
        });
      if (profile.error) throw profile.error;

      if (body.data.deviceIds.length) {
        const assignments = await supabaseAdmin
          .from("user_devices")
          .insert(
            body.data.deviceIds.map((deviceId) => ({
              user_id: data.user.id,
              traccar_device_id: deviceId,
            })),
          );
        if (assignments.error) throw assignments.error;
      }

      await auditAction(
        "user_created",
        "user",
        data.user.id,
        res.locals.authUser.id,
        { role: body.data.role, assignedDeviceCount: body.data.deviceIds.length },
      );

      res.status(201).json({
        id: data.user.id,
        email: data.user.email,
        displayName: body.data.displayName,
        role: body.data.role,
        deviceIds: body.data.deviceIds,
        organizationId,
      });
    } catch (error) {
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
    if (appUser.role === "owner") {
      const { data: targetProfile, error } = await supabaseAdmin
        .from("app_profiles")
        .select("organization_id, role")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      if (
        !targetProfile ||
        targetProfile.organization_id !== appUser.organizationId ||
        targetProfile.role === "developer"
      ) {
        return res.status(403).json({ error: "Acesso negado ao utilizador" });
      }
    }
    try {
      const profileUpdate: Record<string, unknown> = {};
      if (body.data.displayName !== undefined) profileUpdate.display_name = body.data.displayName;
      if (body.data.role !== undefined) profileUpdate.role = body.data.role;
      if (body.data.disabled !== undefined) profileUpdate.disabled = body.data.disabled;

      if (Object.keys(profileUpdate).length) {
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
      invalidateLiveClientsForUser(userId, body.data.disabled === true);
      res.json({ id: userId, ...body.data });
    } catch (error) {
      invalidateLiveClientsForUser(userId, false);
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
    if (appUser.role === "owner") {
      const { data: targetProfile, error } = await supabaseAdmin
        .from("app_profiles")
        .select("organization_id, role")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      if (
        !targetProfile ||
        targetProfile.organization_id !== appUser.organizationId ||
        targetProfile.role === "developer"
      ) {
        return res.status(403).json({ error: "Acesso negado ao utilizador" });
      }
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
      if (appUser.role === "owner" &&
        (!targetProfile ||
          targetProfile.organization_id !== appUser.organizationId ||
          targetProfile.role === "developer")) {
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
      if (appUser.role === "owner" &&
        (targetProfile.organization_id !== appUser.organizationId ||
          targetProfile.role === "developer")) {
        return res.status(403).json({ error: "Acesso negado ao utilizador" });
      }

      const revokedAt = new Date().toISOString();
      const { error: updateError } = await supabaseAdmin
        .from("app_profiles")
        .update({ session_revoked_at: revokedAt })
        .eq("user_id", userId);
      if (updateError) throw updateError;

      const { error: sessionsError } = await supabaseAdmin
        .from("app_sessions")
        .update({ revoked_at: revokedAt })
        .eq("user_id", userId)
        .is("revoked_at", null);
      if (sessionsError) throw sessionsError;

      invalidateLiveClientsForUser(userId, true);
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
