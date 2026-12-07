import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type RequestHandler } from "express";
import { createClient } from "@supabase/supabase-js";
import type { AppUser } from "../src/auth.js";
import {
  createDeviceScope,
  createOwnerDeviceGuard,
  getOrganizationGroupDeviceIds,
  getVehicleOrganizationUpdate,
} from "../src/device-scope.js";
import { createEventHandlers } from "../src/event-routes.js";

process.env.TRACCAR_API_URL ||= "https://example.invalid";
process.env.TRACCAR_EMAIL ||= "test@example.invalid";
process.env.TRACCAR_PASSWORD ||= "test";
process.env.SUPABASE_URL ||= "https://example.invalid";
process.env.SUPABASE_ANON_KEY ||= "test";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test";
const { requireRole, requirePermission } = await import("../src/auth.js");
const { createAlertStore } = await import("../src/supabase/alerts.js");

const orgA = "11111111-1111-4111-8111-111111111111";
const orgChild = "11111111-1111-4111-8111-111111111112";
const orgB = "22222222-2222-4222-8222-222222222222";

function user(role: AppUser["role"], deviceIds: number[] = []): AppUser {
  return {
    id: `${role}-user`, role, displayName: role, disabled: false,
    organizationId: role === "developer" ? null : orgA,
    deviceIds, effectivePermissions: ["alerts.view", "alerts.acknowledge", "vehicles.edit"],
    playbackMaxDays: 0, planCode: null, planLimits: {}, sessionRevokedAt: null,
    planAssigned: true, accessBlockedReason: null,
  };
}

function inFilter(value: string | null): number[] | null {
  return value?.startsWith("in.(")
    ? value.slice(4, -1).split(",").map(Number)
    : null;
}

async function setup(currentUser: AppUser) {
  const vehicles = [
    { traccar_device_id: 10, organization_id: orgA, customer_organization_id: null, deleted_at: null },
    { traccar_device_id: 11, organization_id: orgChild, customer_organization_id: null, deleted_at: null },
    { traccar_device_id: 12, organization_id: orgB, customer_organization_id: orgChild, deleted_at: null },
    { traccar_device_id: 20, organization_id: orgB, customer_organization_id: null, deleted_at: null },
    { traccar_device_id: 21, organization_id: orgA, customer_organization_id: null, deleted_at: "deleted" },
  ];
  const alerts = [10, 11, 12, 20, 21].map((id) => ({
    event_id: id, device_id: id, status: "open",
  }));
  const notifications = [10, 11, 12, 20, 21].map((id) => ({
    id, device_id: id, status: "unread",
  }));
  const audit: number[] = [];
  let deviceUpdates = 0;
  let organizationUpdate: Record<string, string> = {};
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const table = url.pathname.split("/").pop();
        const id = Number(url.searchParams.get("id")?.replace("eq.", ""));
        const eventId = Number(url.searchParams.get("event_id")?.replace("eq.", ""));
        const deviceFilter = inFilter(url.searchParams.get(
          table === "fleet_vehicles" ? "traccar_device_id" : "device_id",
        ));
        if (table === "fleet_vehicles") {
          const filter = url.searchParams.get("or") || "";
          const rows = vehicles.filter((vehicle) =>
            !vehicle.deleted_at &&
            (filter.includes(vehicle.organization_id) ||
              (vehicle.customer_organization_id && filter.includes(vehicle.customer_organization_id))) &&
            (!deviceFilter || deviceFilter.includes(vehicle.traccar_device_id)),
          );
          const offset = Number(url.searchParams.get("offset") || 0);
          const limit = Number(url.searchParams.get("limit") || 1000);
          return Response.json(rows.slice(offset, offset + limit));
        }
        if (table === "alerts") {
          const rows = alerts.filter((alert) =>
            (!eventId || alert.event_id === eventId) &&
            (!deviceFilter || deviceFilter.includes(alert.device_id)),
          );
          if (request.method === "PATCH") {
            const body = await request.json() as { status: string };
            const expected = url.searchParams.get("status")?.replace("eq.", "");
            const row = rows.find((alert) => alert.status === expected);
            if (row) row.status = body.status;
            return Response.json(row ? [row] : []);
          }
          return Response.json(rows);
        }
        if (table === "notifications") {
          const rows = notifications.filter((notification) =>
            (!id || notification.id === id) &&
            (!deviceFilter || deviceFilter.includes(notification.device_id)),
          );
          if (request.method === "PATCH") {
            const row = rows[0];
            if (row) row.status = "read";
            return Response.json(row ? [row] : []);
          }
          return Response.json(rows);
        }
        throw new Error(`Unexpected mock table: ${table}`);
      },
    },
  });
  const scopeDependencies = {
    getOwnerOrganizationIds: async (id: string) => {
      assert.equal(id, orgA);
      return [orgA, orgChild];
    },
    getOrganizationDeviceIds: (ids: string[], devices?: number[]) =>
      getOrganizationGroupDeviceIds(supabase, ids, devices),
  };
  const handlers = createEventHandlers({
    supabase,
    alertStore: createAlertStore(supabase),
    getDeviceScope: createDeviceScope(scopeDependencies),
    async auditAction(_action, _entity, id) { audit.push(id); },
  });
  const app = express();
  app.use(express.json());
  const setUser: RequestHandler = (_req, res, next) => {
    res.locals.appUser = currentUser;
    res.locals.authUser = { id: currentUser.id };
    next();
  };
  app.get("/api/alerts", setUser, requirePermission("alerts.view"), handlers.listAlerts);
  app.post("/api/alerts/:eventId/ack", setUser,
    requireRole("developer", "owner", "manager"),
    requirePermission("alerts.acknowledge"), handlers.acknowledgeAlert);
  app.get("/api/notifications", setUser, requirePermission("alerts.view"), handlers.listNotifications);
  app.post("/api/notifications/:notificationId/read", setUser,
    requirePermission("alerts.view"), handlers.readNotification);
  app.put("/api/devices/:deviceId", setUser, requireRole("developer", "owner"),
    requirePermission("vehicles.edit"), createOwnerDeviceGuard(scopeDependencies),
    (req, res) => {
      deviceUpdates++;
      organizationUpdate = getVehicleOrganizationUpdate(req.body);
      res.json({ ok: true });
    });
  const server = app.listen(0, "localhost");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const request = (path: string, method = "GET", body?: object) =>
    fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    request, audit, alerts, notifications,
    get deviceUpdates() { return deviceUpdates; },
    get organizationUpdate() { return organizationUpdate; },
    close: () => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())),
  };
}

test("owner sees only active vehicles in its tree, including customer organizations", async () => {
  const app = await setup(user("owner"));
  try {
    const alerts = await (await app.request("/api/alerts")).json() as Array<{ device_id: number }>;
    const notifications = await (await app.request("/api/notifications")).json() as Array<{ device_id: number }>;
    assert.deepEqual(alerts.map((row) => row.device_id), [10, 11, 12]);
    assert.deepEqual(notifications.map((row) => row.device_id), [10, 11, 12]);
    assert.equal((await app.request("/api/alerts/11/ack", "POST", { status: "acknowledged" })).status, 200);
    assert.equal((await app.request("/api/alerts/20/ack", "POST", { status: "resolved" })).status, 404);
    assert.equal((await app.request("/api/notifications/11/read", "POST")).status, 200);
    assert.equal((await app.request("/api/notifications/20/read", "POST")).status, 404);
    assert.deepEqual(app.audit, [11]);
    assert.equal(app.alerts.find((row) => row.device_id === 20)?.status, "open");
    assert.equal(app.notifications.find((row) => row.device_id === 20)?.status, "unread");
  } finally { await app.close(); }
});

test("developer retains global access; restricted roles keep assigned-device scope", async () => {
  const developer = await setup(user("developer"));
  const manager = await setup(user("manager", [10]));
  const dispatcher = await setup(user("dispatcher", [11]));
  const viewer = await setup(user("viewer", [12]));
  try {
    assert.equal(((await (await developer.request("/api/alerts")).json()) as unknown[]).length, 5);
    assert.equal(((await (await developer.request("/api/notifications")).json()) as unknown[]).length, 5);
    assert.equal((await developer.request("/api/alerts/20/ack", "POST", { status: "resolved" })).status, 200);
    assert.equal((await developer.request("/api/notifications/20/read", "POST")).status, 200);
    assert.deepEqual((await (await manager.request("/api/alerts")).json() as Array<{ device_id: number }>).map((row) => row.device_id), [10]);
    assert.equal((await manager.request("/api/alerts/20/ack", "POST", { status: "resolved" })).status, 403);
    assert.equal((await manager.request("/api/notifications/20/read", "POST")).status, 403);
    assert.equal((await dispatcher.request("/api/alerts/11/ack", "POST", { status: "resolved" })).status, 403);
    assert.deepEqual((await (await viewer.request("/api/notifications")).json() as Array<{ device_id: number }>).map((row) => row.device_id), [12]);
  } finally { await Promise.all([developer.close(), manager.close(), dispatcher.close(), viewer.close()]); }
});

test("organization vehicle lookup paginates without truncating the owner scope", async () => {
  const offsets: number[] = [];
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const offset = Number(url.searchParams.get("offset") || 0);
        offsets.push(offset);
        return Response.json(Array.from(
          { length: offset === 0 ? 1000 : 1 },
          (_, index) => ({ traccar_device_id: offset + index + 1 }),
        ));
      },
    },
  });
  const ids = await getOrganizationGroupDeviceIds(supabase, [orgA]);
  assert.equal(ids.length, 1001);
  assert.equal(ids[1000], 1001);
  assert.deepEqual(offsets, [0, 1000]);
});

test("owner with no organization fails closed and owner PUT rejects outside devices and organizations", async () => {
  const owner = await setup(user("owner"));
  const unassigned = user("owner");
  unassigned.organizationId = null;
  const noOrganization = await setup(unassigned);
  const developer = await setup(user("developer"));
  try {
    assert.deepEqual(await (await noOrganization.request("/api/alerts")).json(), []);
    assert.deepEqual(await (await noOrganization.request("/api/notifications")).json(), []);
    assert.equal((await noOrganization.request("/api/devices/10", "PUT", { speedLimitKmh: 60 })).status, 404);
    assert.equal((await owner.request("/api/devices/20", "PUT", { speedLimitKmh: 60 })).status, 404);
    assert.equal((await owner.request("/api/devices/11", "PUT", { organizationId: orgB })).status, 403);
    assert.equal((await owner.request("/api/devices/11", "PUT", { customerOrganizationId: orgB })).status, 403);
    assert.equal(owner.deviceUpdates, 0);
    assert.equal((await owner.request("/api/devices/11", "PUT", { speedLimitKmh: 60 })).status, 200);
    assert.deepEqual(owner.organizationUpdate, {});
    assert.equal((await owner.request("/api/devices/11", "PUT", { organizationId: orgChild })).status, 200);
    assert.deepEqual(owner.organizationUpdate, { organization_id: orgChild });
    assert.equal((await developer.request("/api/devices/20", "PUT", { speedLimitKmh: 60 })).status, 200);
  } finally { await Promise.all([owner.close(), noOrganization.close(), developer.close()]); }
});
