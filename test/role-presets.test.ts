import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type Response as ExpressResponse } from "express";
import { createClient } from "@supabase/supabase-js";
import type { AppUser } from "../src/auth.js";
import { createRolePresetHandlers, resolveRolePreset } from "../src/role-presets.js";
import { addLiveClient, invalidateLiveClientsForUser, removeLiveClient } from "../src/live.js";

process.env.TRACCAR_API_URL ||= "https://example.invalid";
process.env.TRACCAR_EMAIL ||= "test@example.invalid";
process.env.TRACCAR_PASSWORD ||= "test";
process.env.SUPABASE_URL ||= "https://example.invalid";
process.env.SUPABASE_ANON_KEY ||= "test";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test";
const { requireRole, requirePermission } = await import("../src/auth.js");

const orgA = "11111111-1111-4111-8111-111111111111";
const childA = "11111111-1111-4111-8111-111111111112";
const orgB = "22222222-2222-4222-8222-222222222222";
const ownerA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ownerB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const developer = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const userA = "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const childUser = "11111111-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const overrideUser = "11111111-cccc-4ccc-8ccc-cccccccccccc";
const userB = "22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function actor(id: string, role: AppUser["role"], organizationId: string | null): AppUser {
  return {
    id, role, organizationId, displayName: null, disabled: false, deviceIds: [],
    effectivePermissions: ["users.manage", "map.view", "trips.view", "vehicles.view"],
    playbackMaxDays: 7, planCode: "test", planLimits: {}, sessionRevokedAt: null,
    planAssigned: true, accessBlockedReason: null,
  };
}

async function setup() {
  const presets = new Map<string, string[]>();
  const audits: Array<{ actor: string; organization: string | null; role: string; previous: string[]; next: string[]; count: number }> = [];
  const revoked: string[] = [];
  const profiles = [
    { id: userA, org: orgA, override: false },
    { id: childUser, org: childA, override: false },
    { id: overrideUser, org: childA, override: true },
    { id: userB, org: orgB, override: false },
  ];
  const root = (org: string | null) => org === childA ? orgA : org;
  const key = (org: string | null, role: string) => `${org || "default"}:${role}`;
  const base = ["map.view", "vehicles.view", "playback.view", "trips.view",
    "alerts.view", "alerts.acknowledge", "reports.view", "geofences.view", "groups.view"];
  const resolved = (org: string | null, role: string) => {
    const orgRoot = root(org);
    const local = orgRoot ? presets.get(key(orgRoot, role)) : undefined;
    const defaultPreset = presets.get(key(null, role));
    return {
      organizationId: orgRoot,
      source: local ? "organization" : defaultPreset ? "default" : "base",
      permissions: local || defaultPreset || null,
    };
  };
  let fail = false;
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const name = new URL(request.url).pathname.split("/").pop();
        const body = await request.json() as {
          p_organization: string | null;
          p_role: string;
          p_actor: string;
          p_base_permissions: string[];
          p_permissions: string[];
        };
        if (fail) return Response.json({ message: "unavailable" }, { status: 503 });
        if (name === "role_preset_owner") return Response.json(root(body.p_organization));
        if (name === "get_role_permission_preset") {
          return Response.json(resolved(body.p_organization, body.p_role));
        }
        if (name === "update_role_permission_preset") {
          const previous = resolved(body.p_organization, body.p_role).permissions || body.p_base_permissions;
          const next = body.p_permissions as string[];
          const changed = previous.some((permission: string) => !next.includes(permission)) ||
            next.some((permission) => !previous.includes(permission));
          const removed = previous.some((permission: string) => !next.includes(permission));
          const affected = profiles.filter((profile) => changed && !profile.override &&
            (body.p_organization
              ? root(profile.org) === body.p_organization
              : !presets.has(key(root(profile.org), body.p_role))));
          presets.set(key(body.p_organization, body.p_role), next);
          audits.push({ actor: body.p_actor, organization: body.p_organization, role: body.p_role,
            previous, next, count: affected.length });
          return Response.json({
            affectedUsersCount: affected.length,
            affectedUserIds: affected.map((profile) => profile.id),
            permissionsRemoved: removed,
          });
        }
        throw new Error(`Unexpected RPC: ${name}`);
      },
    },
  });
  let current = actor(ownerA, "owner", orgA);
  const handlers = createRolePresetHandlers({
    supabase,
    getPlanAccess: async () => ({
      planAssigned: true, blockedReason: null, planCode: "test",
      modules: ["map", "vehicles", "trips", "users"], limits: { exports: false },
    }),
    invalidateLive: (id, accessRevoked) => {
      assert.equal(accessRevoked, true);
      revoked.push(id);
      invalidateLiveClientsForUser(id, accessRevoked);
    },
  });
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.appUser = current; next(); });
  app.get("/api/access/role-presets", requireRole("developer", "owner"),
    requirePermission("users.manage"), handlers.list);
  app.put("/api/access/role-presets/:role", requireRole("developer", "owner"),
    requirePermission("users.manage"), handlers.update);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/access/role-presets`;
  return {
    presets, audits, revoked, profiles, supabase, base,
    use: (user: AppUser) => { current = user; },
    fail: () => { fail = true; },
    list: (query = "") => fetch(`${url}${query}`),
    update: (role: string, body: unknown) => fetch(`${url}/${role}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }),
    close: () => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())),
  };
}

test("Admin A and B cannot read or change each other's organization presets", async () => {
  const api = await setup();
  try {
    assert.equal((await api.list(`?organizationId=${orgB}`)).status, 403);
    assert.equal((await api.update("manager", { organizationId: orgB, permissions: ["map.view"] })).status, 403);
    assert.equal((await api.update("manager", { permissions: ["map.view"] })).status, 200);
    api.use(actor(ownerB, "owner", orgB));
    const result = await (await api.list()).json();
    assert.equal(result.organizationId, orgB);
    assert.equal(result.presets.find((p: { role: string }) => p.role === "manager").source, "base");
    assert.equal((await api.list(`?organizationId=${orgA}`)).status, 403);
    assert.equal((await api.update("manager", { organizationId: orgA, permissions: [] })).status, 403);
    assert.equal(api.audits.length, 1);
  } finally { await api.close(); }
});

test("only assignable permissions within actor and plan limits can be saved", async () => {
  const api = await setup();
  try {
    assert.equal((await api.update("owner", { permissions: [] })).status, 400);
    assert.equal((await api.update("developer", { permissions: [] })).status, 400);
    assert.equal((await api.update("manager", { permissions: ["platform.manage_plans"] })).status, 403);
    assert.equal((await api.update("manager", { permissions: ["alerts.view"] })).status, 403);
    assert.equal((await api.update("manager", { permissions: ["vehicles.view", "vehicles.view"] })).status, 400);
    api.use({ ...actor(ownerA, "owner", orgA), effectivePermissions: ["users.manage", "vehicles.export"] });
    assert.equal((await api.update("manager", { permissions: ["vehicles.export"] })).status, 403);
    api.use(actor(userA, "manager", orgA));
    assert.equal((await api.list()).status, 403);
    assert.equal((await api.update("viewer", { permissions: [] })).status, 403);
    assert.equal(api.audits.length, 0);
  } finally { await api.close(); }
});

test("updates audit counts and revoke only inherited users in the Admin tree on removals", async () => {
  const api = await setup();
  const liveClients = [userA, childUser, overrideUser, userB, userA].map((id, index) => {
    const response = new EventEmitter() as ExpressResponse;
    const state = { response, ended: false, messages: [] as string[] };
    response.write = ((message: string) => { state.messages.push(message); return true; }) as ExpressResponse["write"];
    response.end = (() => { state.ended = true; return response; }) as ExpressResponse["end"];
    if (index < 4) addLiveClient(response, actor(id, "manager", id === userB ? orgB : orgA));
    return state;
  });
  try {
    const first = await api.update("manager", { permissions: ["map.view"] });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).affectedUsersCount, 2);
    assert.deepEqual(api.revoked.sort(), [userA, childUser].sort());
    assert.deepEqual(liveClients.map((client) => client.ended), [true, true, false, false, false]);
    assert.match(liveClients[0].messages[0], /accessRevoked/);
    assert.deepEqual(api.audits[0], {
      actor: ownerA, organization: orgA, role: "manager", previous: api.base,
      next: ["map.view"], count: 2,
    });
    api.revoked.length = 0;
    addLiveClient(liveClients[4].response, actor(userA, "manager", orgA));
    const added = await api.update("manager", { permissions: ["map.view", "trips.view"] });
    assert.equal((await added.json()).affectedUsersCount, 2);
    assert.deepEqual(api.revoked, []);
    assert.equal(liveClients[4].ended, false);
    assert.equal(api.profiles.find((profile) => profile.id === overrideUser)?.override, true);
    assert.deepEqual((await resolveRolePreset(api.supabase, childA, "manager")).permissions,
      ["map.view", "trips.view"]);
    assert.equal((await resolveRolePreset(api.supabase, orgB, "manager")).source, "base");
  } finally {
    liveClients.forEach((client) => removeLiveClient(client.response));
    await api.close();
  }
});

test("developer default applies only to organizations without their own preset", async () => {
  const api = await setup();
  try {
    await api.update("manager", { permissions: ["map.view"] });
    api.revoked.length = 0;
    api.use(actor(developer, "developer", null));
    const response = await api.update("manager", { permissions: ["trips.view"] });
    assert.equal((await response.json()).affectedUsersCount, 1);
    assert.deepEqual(api.revoked, [userB]);
    assert.deepEqual((await resolveRolePreset(api.supabase, orgA, "manager")).permissions, ["map.view"]);
    assert.deepEqual((await resolveRolePreset(api.supabase, orgB, "manager")).permissions, ["trips.view"]);
    assert.equal((await api.list(`?organizationId=${childA}`)).status, 200);
  } finally { await api.close(); }
});

test("RPC errors fail explicitly instead of returning a successful update", async () => {
  const api = await setup();
  try {
    api.fail();
    assert.equal((await api.update("manager", { permissions: ["map.view"] })).status, 503);
    assert.equal((await api.list()).status, 503);
    assert.deepEqual(api.revoked, []);
  } finally { await api.close(); }
});
