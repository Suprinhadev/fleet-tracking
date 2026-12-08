import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { createClient } from "@supabase/supabase-js";
import type { AppUser } from "../src/auth.js";
import { createTripsBatchHandler } from "../src/trips-batch-routes.js";
import { createTripsBatchScope } from "../src/trips-batch-scope.js";

process.env.TRACCAR_API_URL ||= "https://example.invalid";
process.env.TRACCAR_EMAIL ||= "test@example.invalid";
process.env.TRACCAR_PASSWORD ||= "test";
process.env.SUPABASE_URL ||= "https://example.invalid";
process.env.SUPABASE_ANON_KEY ||= "test";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test";
const { requirePermission } = await import("../src/auth.js");

const orgA = "11111111-1111-4111-8111-111111111111";
const orgChild = "11111111-1111-4111-8111-111111111112";
const orgB = "22222222-2222-4222-8222-222222222222";

function user(role: AppUser["role"], organizationId: string | null, deviceIds: number[] = []): AppUser {
  return {
    id: role === "owner" ? `owner-${organizationId}` : role,
    role, displayName: role, disabled: false, organizationId, deviceIds,
    effectivePermissions: ["trips.view", "playback.view"], playbackMaxDays: 7,
    planCode: "test", planLimits: {}, sessionRevokedAt: null,
    planAssigned: true, accessBlockedReason: null,
  };
}

function values(value: string | null): string[] {
  assert.ok(value?.startsWith("in.(") && value.endsWith(")"));
  return value.slice(4, -1).split(",");
}

async function setup(currentUser: AppUser, options: {
  overlappingOwner?: boolean;
  failScope?: boolean;
  failedDeviceIds?: number[];
  wrongDeviceIds?: number[];
} = {}) {
  const owners = [
    { user_id: `owner-${orgA}`, organization_id: orgA, role: "owner" },
    { user_id: `owner-${orgB}`, organization_id: orgB, role: "owner" },
    ...(options.overlappingOwner ? [{ user_id: "nested-owner", organization_id: orgChild, role: "owner" }] : []),
  ];
  const vehicles = [
    { traccar_device_id: 10, organization_id: orgA, customer_organization_id: null, deleted_at: null },
    { traccar_device_id: 11, organization_id: orgChild, customer_organization_id: null, deleted_at: null },
    { traccar_device_id: 20, organization_id: orgB, customer_organization_id: orgA, deleted_at: null },
    { traccar_device_id: 12, organization_id: orgA, customer_organization_id: null, deleted_at: "deleted" },
    ...Array.from({ length: 6 }, (_, index) => ({
      traccar_device_id: 30 + index, organization_id: orgA,
      customer_organization_id: null, deleted_at: null,
    })),
  ];
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (options.failScope) return Response.json({ message: "scope failure" }, { status: 503 });
        const organizationIds = values(url.searchParams.get("organization_id"));
        if (url.pathname.endsWith("/app_profiles")) {
          return Response.json(owners.filter((owner) =>
            organizationIds.includes(owner.organization_id)).slice(0, 2));
        }
        assert.ok(url.pathname.endsWith("/fleet_vehicles"));
        const deviceIds = values(url.searchParams.get("traccar_device_id")).map(Number);
        assert.equal(url.searchParams.get("deleted_at"), "is.null");
        return Response.json(vehicles.filter((vehicle) =>
          organizationIds.includes(vehicle.organization_id) && !vehicle.deleted_at &&
          deviceIds.includes(vehicle.traccar_device_id)));
      },
    },
  });
  const calls: number[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const app = express();
  app.get("/api/reports/trips/batch", (_req, res, next) => {
    res.locals.appUser = currentUser;
    next();
  }, requirePermission("trips.view"), createTripsBatchHandler({
    getAllowedDeviceIds: createTripsBatchScope({
      supabase,
      getOrganizationTree: async (id) => id === orgA ? [orgA, orgChild] : [orgB],
      getOrganizationAncestors: async (id) => id === orgChild ? [orgChild, orgA] : [id],
    }),
    async getTrips(query) {
      calls.push(query.deviceId);
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 5));
      concurrent--;
      if (options.failedDeviceIds?.includes(query.deviceId)) throw new Error("Traccar unavailable");
      if (options.wrongDeviceIds?.includes(query.deviceId)) return [{ deviceId: 20 }];
      return [{ deviceId: query.deviceId }];
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/reports/trips/batch`;
  const now = Date.now();
  const request = (ids: string[], extra: Record<string, string> = {}) => {
    const query = new URLSearchParams({
      from: new Date(now - 60_000).toISOString(),
      to: new Date(now).toISOString(),
      ...extra,
    });
    for (const id of ids) query.append("deviceIds", id);
    return fetch(`${base}?${query}`);
  };
  return {
    request, calls, maxConcurrent: () => maxConcurrent,
    close: () => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())),
  };
}

test("Admin A and B cannot retrieve each other's trips, including cross-customer associations", async () => {
  const a = await setup(user("owner", orgA));
  const b = await setup(user("owner", orgB));
  try {
    const resultA = await (await a.request(["10", "11", "20", "12"])).json();
    assert.deepEqual(resultA, { tripsByDevice: { 10: [{ deviceId: 10 }], 11: [{ deviceId: 11 }] }, failedDeviceIds: [] });
    assert.deepEqual(a.calls, [10, 11]);
    assert.deepEqual(await (await a.request(["20"])).json(), { tripsByDevice: {}, failedDeviceIds: [] });
    assert.deepEqual(a.calls, [10, 11]);
    const resultB = await (await b.request(["10", "11", "20"])).json();
    assert.deepEqual(resultB, { tripsByDevice: { 20: [{ deviceId: 20 }] }, failedDeviceIds: [] });
    assert.deepEqual(b.calls, [20]);
  } finally { await Promise.all([a.close(), b.close()]); }
});

test("developer is global and a manager is limited to assigned vehicles within the Admin tree", async () => {
  const developer = await setup(user("developer", null));
  const manager = await setup(user("manager", orgChild, [10, 20]));
  try {
    assert.deepEqual(await (await developer.request(["10", "20"])).json(),
      { tripsByDevice: { 10: [{ deviceId: 10 }], 20: [{ deviceId: 20 }] }, failedDeviceIds: [] });
    assert.deepEqual(await (await manager.request(["10", "11", "20"])).json(),
      { tripsByDevice: { 10: [{ deviceId: 10 }] }, failedDeviceIds: [] });
    assert.deepEqual(manager.calls, [10]);
  } finally { await Promise.all([developer.close(), manager.close()]); }
});

test("invalid queries and playback limits fail before accessing Traccar", async () => {
  const api = await setup(user("owner", orgA));
  try {
    assert.equal((await api.request([])).status, 400);
    assert.equal((await api.request(["0"])).status, 400);
    assert.equal((await api.request(Array(51).fill("10"))).status, 400);
    assert.equal((await api.request(["10"], { other: "unexpected" })).status, 400);
    assert.equal((await api.request(["10"], { from: "2020-01-02T00:00:00Z", to: "2020-01-01T00:00:00Z" })).status, 400);
    assert.equal((await api.request(["10"], { from: "2020-01-01T00:00:00Z" })).status, 403);
    assert.deepEqual(api.calls, []);
  } finally { await api.close(); }
});

test("partial failures are explicit, duplicates are removed and concurrency is bounded", async () => {
  const api = await setup(user("owner", orgA), { failedDeviceIds: [31] });
  try {
    const response = await api.request(["30", "31", "32", "33", "34", "35", "30"]);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      tripsByDevice: { 30: [{ deviceId: 30 }], 32: [{ deviceId: 32 }], 33: [{ deviceId: 33 }], 34: [{ deviceId: 34 }], 35: [{ deviceId: 35 }] },
      failedDeviceIds: [31],
    });
    assert.equal(api.calls.length, 6);
    assert.equal(api.maxConcurrent(), 4);
  } finally { await api.close(); }
});

test("ambiguous or unavailable Admin scope fails closed", async () => {
  for (const options of [{ overlappingOwner: true }, { failScope: true }]) {
    const api = await setup(user("owner", orgA), options);
    try {
      assert.equal((await api.request(["10"])).status, 503);
      assert.deepEqual(api.calls, []);
    } finally { await api.close(); }
  }
});

test("missing access and mismatched Traccar responses never expose trips", async () => {
  const withoutPermission = user("owner", orgA);
  withoutPermission.effectivePermissions = [];
  const denied = await setup(withoutPermission);
  const missingOrg = await setup(user("owner", null));
  const mismatched = await setup(user("owner", orgA), { wrongDeviceIds: [10] });
  try {
    assert.equal((await denied.request(["10"])).status, 403);
    assert.deepEqual(await (await missingOrg.request(["10"])).json(), { tripsByDevice: {}, failedDeviceIds: [] });
    assert.deepEqual(await (await mismatched.request(["10"])).json(), { tripsByDevice: {}, failedDeviceIds: [10] });
    assert.deepEqual(denied.calls, []);
    assert.deepEqual(missingOrg.calls, []);
  } finally { await Promise.all([denied.close(), missingOrg.close(), mismatched.close()]); }
});
