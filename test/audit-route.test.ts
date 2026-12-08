import assert from "node:assert/strict";
import test from "node:test";
import express, { type RequestHandler } from "express";
import type { AddressInfo } from "node:net";
import type { AppUser } from "../src/auth.js";
import {
  buildAuditVisibilityFilter,
  createAuditHandler,
  type AuditVisibilityScope,
} from "../src/audit-routes.js";

type TestRole = AppUser["role"];

function createUser(
  role: TestRole,
  id: string,
  organizationId: string | null,
  deviceIds: number[] = [],
  effectivePermissions = ["audit.view"],
): AppUser {
  return {
    id,
    role,
    displayName: role,
    disabled: false,
    organizationId,
    deviceIds,
    effectivePermissions,
    playbackMaxDays: 0,
    planCode: "complete",
    planLimits: {},
    sessionRevokedAt: null,
    planAssigned: true,
    accessBlockedReason: null,
  };
}

const entries = [
  {
    id: 1,
    action: "owner_action",
    entity_type: "user",
    entity_id: "owner",
    user_id: "owner",
    details: {},
    created_at: "2026-12-01T00:00:00.000Z",
    organization_id: null,
  },
  {
    id: 2,
    action: "geofence_devices_assigned",
    entity_type: "geofence",
    entity_id: "55",
    user_id: "child-user",
    details: { deviceIds: [12] },
    created_at: "2026-12-02T00:00:00.000Z",
    organization_id: "child-org",
  },
  {
    id: 3,
    action: "other_org_action",
    entity_type: "vehicle",
    entity_id: "99",
    user_id: "other-user",
    details: {},
    created_at: "2026-12-03T00:00:00.000Z",
    organization_id: "other-org",
  },
  {
    id: 4,
    action: "assigned_vehicle_updated",
    entity_type: "vehicle",
    entity_id: "12",
    user_id: "owner",
    details: {},
    created_at: "2026-12-04T00:00:00.000Z",
    organization_id: "other-org",
  },
  {
    id: 5,
    action: "alert_acknowledged",
    entity_type: "alert",
    entity_id: "810",
    user_id: "owner",
    details: {},
    created_at: "2026-12-05T00:00:00.000Z",
    organization_id: "other-org",
  },
  {
    id: 6,
    action: "manager_action",
    entity_type: "user",
    entity_id: "manager",
    user_id: "manager",
    details: {},
    created_at: "2026-12-06T00:00:00.000Z",
    organization_id: "other-org",
  },
  {
    id: 7,
    action: "dispatcher_action",
    entity_type: "user",
    entity_id: "dispatcher",
    user_id: "dispatcher",
    details: {},
    created_at: "2026-12-07T00:00:00.000Z",
    organization_id: "other-org",
  },
];

function matchesScope(
  entry: (typeof entries)[number],
  scope: AuditVisibilityScope,
): boolean {
  if (scope.kind === "global") return true;
  if (entry.user_id === scope.actorId) return true;
  if (scope.kind === "organization") {
    return Boolean(entry.organization_id && scope.organizationIds.includes(entry.organization_id));
  }
  if (
    entry.entity_type === "vehicle" &&
    entry.entity_id !== null &&
    scope.deviceIds.includes(Number(entry.entity_id))
  ) return true;
  if (
    entry.entity_type === "geofence" || entry.entity_type === "group"
  ) {
    const deviceIds = Reflect.get(entry.details, "deviceIds");
    if (
      Array.isArray(deviceIds) &&
      deviceIds.some((deviceId) => scope.deviceIds.includes(Number(deviceId)))
    ) return true;
  }
  return entry.entity_type === "alert" &&
    entry.entity_id !== null &&
    scope.alertEventIds.includes(Number(entry.entity_id));
}

async function requestAudit(
  user: AppUser,
): Promise<{ status: number; body: { entries?: Array<{ action: string }> } }> {
  const app = express();
  const setUser: RequestHandler = (_req, res, next) => {
    res.locals.appUser = user;
    next();
  };
  app.get("/api/audit", setUser, createAuditHandler({
    getOwnerOrganizationIds: async (organizationId) => {
      assert.equal(organizationId, "owner-org");
      return ["owner-org", "child-org"];
    },
    getAlertEventIds: async (deviceIds) => {
      assert.deepEqual(deviceIds, [12]);
      return [810];
    },
    listAuditPage: async (scope, _filters, offset) => {
      const visible = entries
        .filter((entry) => matchesScope(entry, scope))
        .sort((left, right) =>
          Date.parse(right.created_at) - Date.parse(left.created_at)
        );
      return { rows: visible.slice(offset, offset + 50), count: visible.length };
    },
    getActorDisplayNames: async (userIds) =>
      new Map(userIds.map((id) => [id, `Name ${id}`])),
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/audit`);
    return {
      status: response.status,
      body: await response.json() as { entries?: Array<{ action: string }> },
    };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("developer receives global audit including geofence_devices_assigned", async () => {
  const response = await requestAudit(createUser("developer", "developer", null));
  assert.equal(response.status, 200);
  assert.equal(response.body.entries?.length, entries.length);
  assert.ok(response.body.entries?.some((entry) =>
    entry.action === "geofence_devices_assigned"
  ));
});

test("owner sees own and organization-tree actions but not another organization's records", async () => {
  const response = await requestAudit(createUser("owner", "owner", "owner-org"));
  assert.equal(response.status, 200);
  assert.deepEqual(
    response.body.entries?.map((entry) => entry.action),
    [
      "alert_acknowledged",
      "assigned_vehicle_updated",
      "geofence_devices_assigned",
      "owner_action",
    ],
  );
  assert.ok(!response.body.entries?.some((entry) => entry.action === "other_org_action"));
});

test("manager sees own and assigned-device audit, including geofence assignment", async () => {
  const response = await requestAudit(
    createUser("manager", "manager", "owner-org", [12]),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(
    response.body.entries?.map((entry) => entry.action),
    [
      "manager_action",
      "alert_acknowledged",
      "assigned_vehicle_updated",
      "geofence_devices_assigned",
    ],
  );
  assert.ok(!response.body.entries?.some((entry) => entry.action === "other_org_action"));
});

test("dispatcher sees only own and assigned-device audit", async () => {
  const response = await requestAudit(
    createUser("dispatcher", "dispatcher", "owner-org", [12]),
  );
  assert.equal(response.status, 200);
  assert.ok(response.body.entries?.some((entry) =>
    entry.action === "dispatcher_action"
  ));
  assert.ok(response.body.entries?.some((entry) =>
    entry.action === "geofence_devices_assigned"
  ));
  assert.ok(!response.body.entries?.some((entry) => entry.action === "other_org_action"));
});

test("manager without audit.view and viewer with audit.view are denied", async () => {
  const manager = await requestAudit(
    createUser("manager", "manager", "owner-org", [12], []),
  );
  const viewer = await requestAudit(
    createUser("viewer", "viewer", "owner-org", [12]),
  );
  assert.equal(manager.status, 403);
  assert.equal(viewer.status, 403);
});

test("server-side query filters include only the selected organization or device scope", () => {
  assert.equal(
    buildAuditVisibilityFilter({
      kind: "organization",
      actorId: "owner",
      organizationIds: ["owner-org", "child-org"],
    }),
    "organization_id.in.(owner-org,child-org),and(user_id.eq.owner,organization_id.is.null)",
  );
  assert.equal(
    buildAuditVisibilityFilter({
      kind: "assigned_devices",
      actorId: "manager",
      deviceIds: [12],
      alertEventIds: [810],
    }),
    "user_id.eq.manager,and(entity_type.eq.vehicle,entity_id.eq.12),details->deviceIds.cs.[12],and(entity_type.eq.alert,entity_id.eq.810)",
  );
});
