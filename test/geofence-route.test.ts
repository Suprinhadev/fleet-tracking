import assert from "node:assert/strict";
import test from "node:test";
import express, { type RequestHandler } from "express";
import type { AddressInfo } from "node:net";
import type { AppUser } from "../src/auth.js";
import {
  createGeofenceCreateHandler,
  createGeofenceDeleteHandler,
  createGeofenceDeviceAssignmentHandler,
} from "../src/geofence-routes.js";

const owner: AppUser = {
  id: "owner-id",
  role: "owner",
  displayName: "Owner",
  disabled: false,
  organizationId: "organization-id",
  deviceIds: [12, 34],
  effectivePermissions: ["geofences.create", "geofences.edit", "geofences.delete"],
  playbackMaxDays: 0,
  planCode: "complete",
  planLimits: {},
  sessionRevokedAt: null,
  planAssigned: true,
  accessBlockedReason: null,
};

const setTestUser: RequestHandler = (_req, res, next) => {
  res.locals.appUser = owner;
  res.locals.authUser = { id: owner.id };
  next();
};

async function requestRoute(
  method: "DELETE" | "POST",
  routePattern: string,
  requestPath: string,
  handler: RequestHandler,
  body?: unknown,
): Promise<number> {
  const app = express();
  app.use(express.json());
  if (method === "POST") app.post(routePattern, setTestUser, handler);
  else app.delete(routePattern, setTestUser, handler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}${requestPath}`,
      {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      },
    );
    await response.arrayBuffer();
    return response.status;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("POST /api/geofences sends one permission object per Traccar request", async () => {
  const permissionRequests: Array<{ path: string; body: unknown }> = [];
  const status = await requestRoute(
    "POST",
    "/api/geofences",
    "/api/geofences",
    createGeofenceCreateHandler({
      getGeofenceDeviceIds: async () => [12, 34],
      resolveOrganizationId: async () => "org-a",
      recordOwnership: async () => {},
      removeOwnership: async () => {},
      traccar: {
        post: async <T>(path: string) => {
          assert.equal(path, "/api/geofences");
          return { id: 55, name: "Depot" } as T;
        },
        postNoContent: async (path, body) => {
          permissionRequests.push({ path, body });
        },
        delete: async () => {},
      },
      auditAction: async () => {},
    }),
    {
      name: "Depot",
      area: "CIRCLE (0,0,500)",
      deviceIds: [12, 34, 12],
    },
  );

  assert.equal(status, 201);
  assert.deepEqual(permissionRequests, [
    { path: "/api/permissions", body: { deviceId: 12, geofenceId: 55 } },
    { path: "/api/permissions", body: { deviceId: 34, geofenceId: 55 } },
  ]);
  assert.ok(permissionRequests.every(({ body }) =>
    typeof body === "object" && body !== null && !Array.isArray(body)
  ));
});

test("creation route rejects an empty device list before calling Traccar", async () => {
  let traccarCalls = 0;
  let auditCalls = 0;
  const status = await requestRoute(
    "POST",
    "/api/geofences",
    "/api/geofences",
    createGeofenceCreateHandler({
      getGeofenceDeviceIds: async () => [12, 34],
      resolveOrganizationId: async () => "org-a",
      recordOwnership: async () => {},
      removeOwnership: async () => {},
      traccar: {
        post: async <T>() => {
          traccarCalls++;
          return { id: 55 } as T;
        },
        postNoContent: async () => {
          traccarCalls++;
        },
        delete: async () => {
          traccarCalls++;
        },
      },
      auditAction: async () => {
        auditCalls++;
      },
    }),
    {
      name: "Depot",
      area: "CIRCLE (0,0,500)",
      deviceIds: [],
    },
  );

  assert.equal(status, 400);
  assert.equal(traccarCalls, 0);
  assert.equal(auditCalls, 0);
});

test("assignment route rejects a device when the owner has no visible vehicles", async () => {
  let traccarCalls = 0;
  const status = await requestRoute(
    "POST",
    "/api/geofences/:geofenceId/devices",
    "/api/geofences/55/devices",
    createGeofenceDeviceAssignmentHandler({
      getVisibleGeofences: async () => [{ id: 55 }],
      getGeofenceDeviceIds: async () => [],
      traccar: {
        postNoContent: async () => {
          traccarCalls++;
        },
        delete: async () => {
          traccarCalls++;
        },
      },
      auditAction: async () => {
        traccarCalls++;
      },
    }),
    { deviceIds: [34] },
  );

  assert.equal(status, 403);
  assert.equal(traccarCalls, 0);
});

test("assignment route rolls back successful links after a partial failure", async () => {
  let permissionCount = 0;
  let rollback: { path: string; body: unknown } | undefined;
  let auditCount = 0;
  const status = await requestRoute(
    "POST",
    "/api/geofences/:geofenceId/devices",
    "/api/geofences/55/devices",
    createGeofenceDeviceAssignmentHandler({
      getVisibleGeofences: async () => [{ id: 55 }],
      getGeofenceDeviceIds: async () => [12, 34],
      traccar: {
        postNoContent: async () => {
          permissionCount++;
          if (permissionCount === 2) throw new Error("Traccar assignment failed");
        },
        delete: async (path, body) => {
          rollback = { path, body };
        },
      },
      auditAction: async () => {
        auditCount++;
      },
    }),
    { deviceIds: [12, 34] },
  );

  assert.equal(status, 502);
  assert.deepEqual(rollback, {
    path: "/api/permissions/bulk",
    body: [{ deviceId: 12, geofenceId: 55 }],
  });
  assert.equal(auditCount, 0);
});

test("successful assignment records geofence_devices_assigned", async () => {
  const auditActions: Array<{
    action: string;
    entityType: string;
    entityId: string | number | null;
    userId: string;
    details?: Record<string, unknown>;
  }> = [];
  const status = await requestRoute(
    "POST",
    "/api/geofences/:geofenceId/devices",
    "/api/geofences/55/devices",
    createGeofenceDeviceAssignmentHandler({
      getVisibleGeofences: async () => [{ id: 55 }],
      getGeofenceDeviceIds: async () => [12, 34],
      traccar: {
        postNoContent: async () => {},
        delete: async () => {},
      },
      auditAction: async (action, entityType, entityId, userId, details) => {
        auditActions.push({ action, entityType, entityId, userId, details });
      },
    }),
    { deviceIds: [12, 34] },
  );

  assert.equal(status, 204);
  assert.deepEqual(auditActions, [{
    action: "geofence_devices_assigned",
    entityType: "geofence",
    entityId: 55,
    userId: owner.id,
    details: { deviceIds: [12, 34] },
  }]);
});

test("owner cannot delete a geofence outside the visible device scope", async () => {
  let traccarCalls = 0;
  const status = await requestRoute(
    "DELETE",
    "/api/geofences/:geofenceId",
    "/api/geofences/55",
    createGeofenceDeleteHandler({
      getVisibleGeofences: async () => [],
      removeOwnership: async () => {},
      traccar: {
        postNoContent: async () => {},
        delete: async () => {
          traccarCalls++;
        },
      },
      auditAction: async () => {
        traccarCalls++;
      },
    }),
  );

  assert.equal(status, 403);
  assert.equal(traccarCalls, 0);
});
