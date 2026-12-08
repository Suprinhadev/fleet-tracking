import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import type { AppUser } from "../src/auth.js";
import { filterGeofencesByOwnership, getGeofencesForUser } from "../src/geofences.js";
import { createGeofenceCreateHandler, createGeofenceDeleteHandler } from "../src/geofence-routes.js";

test("Admin A and B cannot list, create or delete each other's geofences", async () => {
  const all = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  const owners = [
    { traccar_geofence_id: 1, organization_id: "A" },
    { traccar_geofence_id: 2, organization_id: "B" },
    { traccar_geofence_id: 4, organization_id: "A" },
    { traccar_geofence_id: 5, organization_id: "A" },
  ];
  const links: Record<number, number[]> = { 1: [10], 2: [20], 3: [10, 20], 4: [10, 20], 5: [10] };
  const visible = async (user: AppUser) => {
    const assigned = user.organizationId === "A" ? [10] : [20];
    const fences = await getGeofencesForUser(user.role, assigned, async (query) =>
      all.filter((fence) => !query || links[fence.id].includes(query.deviceId)));
    return filterGeofencesByOwnership(fences, [user.organizationId!], owners, assigned,
      async (id) => ({ deviceIds: links[id], groupIds: id === 5 ? [99] : [] }));
  };
  let created = 0;
  const deleted: number[] = [];
  const traccar = {
    post: async <T>() => { created++; return { id: 5 } as T; },
    postNoContent: async () => {},
    delete: async (path: string) => { deleted.push(Number(path.split("/").pop())); },
  };
  const app = express();
  app.use(express.json(), (req, res, next) => {
    const organizationId = req.header("x-test-admin") === "B" ? "B" : "A";
    res.locals.appUser = { role: "owner", id: organizationId, organizationId, deviceIds: [] };
    res.locals.authUser = { id: organizationId };
    next();
  });
  app.get("/api/geofences", async (_req, res) => res.json(await visible(res.locals.appUser)));
  app.post("/api/geofences", createGeofenceCreateHandler({
    traccar, getGeofenceDeviceIds: async (user) => user.organizationId === "A" ? [10] : [20],
    resolveOrganizationId: async (user) => user.organizationId,
    recordOwnership: async () => {}, removeOwnership: async () => {}, auditAction: async () => {},
  }));
  app.delete("/api/geofences/:geofenceId", createGeofenceDeleteHandler({
    traccar, getVisibleGeofences: visible, removeOwnership: async () => {}, auditAction: async () => {},
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const request = (path: string, method: string, admin: string, body?: object) =>
      fetch(base + path, { method, headers: { "x-test-admin": admin, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.deepEqual(await (await request("/api/geofences", "GET", "A")).json(), [{ id: 1 }]);
    assert.deepEqual(await (await request("/api/geofences", "GET", "B")).json(), [{ id: 2 }]);
    assert.equal((await request("/api/geofences", "POST", "A",
      { name: "Cross", area: "CIRCLE (0,0,500)", deviceIds: [20] })).status, 403);
    assert.equal((await request("/api/geofences", "POST", "B",
      { name: "Cross", area: "CIRCLE (0,0,500)", deviceIds: [10] })).status, 403);
    assert.equal(created, 0);
    assert.equal((await request("/api/geofences/2", "DELETE", "A")).status, 403);
    assert.equal((await request("/api/geofences/1", "DELETE", "B")).status, 403);
    assert.deepEqual(deleted, []);
    assert.equal((await request("/api/geofences/1", "DELETE", "A")).status, 204);
    assert.deepEqual(deleted, [1]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
