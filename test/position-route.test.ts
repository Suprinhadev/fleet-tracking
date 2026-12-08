import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import type { AppUser } from "../src/auth.js";
import { createDeviceScope } from "../src/device-scope.js";
import { createPositionHandler } from "../src/position-routes.js";

function user(role: AppUser["role"], deviceIds: number[] = []): AppUser {
  return {
    id: role, role, displayName: role, disabled: false,
    organizationId: role === "developer" ? null : "parent",
    deviceIds, effectivePermissions: ["map.view"], playbackMaxDays: 0,
    planCode: null, planLimits: {}, sessionRevokedAt: null,
    planAssigned: true, accessBlockedReason: null,
  };
}

async function setup(currentUser: AppUser, failScope = false) {
  let positionCalls = 0;
  const scope = createDeviceScope({
    getOwnerOrganizationIds: async (id) => {
      if (failScope) throw new Error("scope unavailable");
      assert.equal(id, "parent");
      return ["parent", "child"];
    },
    getUserOrganizationIds: async () => {
      if (failScope) throw new Error("scope unavailable");
      return ["parent", "child"];
    },
    getOrganizationDeviceIds: async (ids, deviceIds) => {
      assert.deepEqual(ids, ["parent", "child"]);
      return [10, 11].filter((id) => !deviceIds || deviceIds.includes(id));
    },
  });
  const app = express();
  app.get("/api/positions", (_req, res, next) => {
    res.locals.appUser = currentUser;
    next();
  }, createPositionHandler({
    getDeviceScope: scope,
    getPositions: async (query) => {
      positionCalls++;
      return [10, 11, 20]
        .filter((deviceId) => query.deviceId === undefined || query.deviceId === deviceId)
        .map((deviceId) => ({ deviceId }));
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    request: (query = "") => fetch(`${base}/api/positions${query}`),
    calls: () => positionCalls,
    close: () => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())),
  };
}

test("positions are scoped by role including an owner's child organization", async () => {
  for (const [currentUser, expected] of [
    [user("developer"), [10, 11, 20]],
    [user("owner"), [10, 11]],
    [user("manager", [20]), []],
    [user("manager", [10, 20]), [10]],
    [user("manager"), []],
  ] as const) {
    const api = await setup(currentUser);
    try {
      const response = await api.request();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), expected.map((deviceId) => ({ deviceId })));
      assert.equal(api.calls(), expected.length ? 1 : 0);
    } finally { await api.close(); }
  }
});

test("a requested device outside the owner scope is not returned", async () => {
  const api = await setup(user("owner"));
  try {
    assert.deepEqual(await (await api.request("?deviceId=20")).json(), []);
    assert.deepEqual(await (await api.request("?deviceId=11")).json(), [{ deviceId: 11 }]);
  } finally { await api.close(); }
});

test("positions fail closed on scope errors and retain query validation", async () => {
  const api = await setup(user("owner"), true);
  try {
    assert.equal((await api.request("?deviceId=invalid")).status, 400);
    assert.equal((await api.request("?from=2026-01-01T00%3A00%3A00Z")).status, 400);
    assert.equal((await api.request()).status, 502);
    assert.equal(api.calls(), 0);
  } finally { await api.close(); }
});
