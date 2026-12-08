import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type RequestHandler } from "express";
import { createClient } from "@supabase/supabase-js";
import type { AppUser } from "../src/auth.js";
import { createUserOverviewHandler } from "../src/user-overview-routes.js";

process.env.TRACCAR_API_URL ||= "https://example.invalid";
process.env.TRACCAR_EMAIL ||= "test@example.invalid";
process.env.TRACCAR_PASSWORD ||= "test";
process.env.SUPABASE_URL ||= "https://example.invalid";
process.env.SUPABASE_ANON_KEY ||= "test";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test";
const { requireRole, requirePermission } = await import("../src/auth.js");

const target = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ownerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const orgA = "11111111-1111-4111-8111-111111111111";
const orgChild = "11111111-1111-4111-8111-111111111112";
const orgB = "22222222-2222-4222-8222-222222222222";

function makeUser(role: AppUser["role"], permissions = ["users.manage", "vehicles.view", "audit.view"]): AppUser {
  return {
    id: ownerId,
    role,
    displayName: role,
    disabled: false,
    organizationId: role === "developer" ? null : orgA,
    deviceIds: [],
    effectivePermissions: permissions,
    playbackMaxDays: 0,
    planCode: "complete",
    planLimits: {},
    sessionRevokedAt: null,
    planAssigned: true,
    accessBlockedReason: null,
  };
}

type Options = {
  targetId?: string;
  profileOrg?: string | null;
  profileRole?: string;
  noProfile?: boolean;
  authStatus?: number;
  failTable?: string;
  assignments?: number[];
};

async function requestOverview(user: AppUser, options: Options = {}) {
  const calls: URL[] = [];
  let deviceCalls = 0;
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        calls.push(url);
        const name = url.pathname.split("/").pop();
        if (options.failTable === name) {
          return Response.json({ message: "database failure" }, { status: 500 });
        }
        if (url.pathname.includes("/auth/v1/admin/users/")) {
          if (options.authStatus) {
            return Response.json({ message: "auth failure" }, { status: options.authStatus });
          }
          return Response.json({
            id: target,
            email: "person@example.invalid",
            user_metadata: { contact: "123", whatsapp: "456", secret: "do-not-return" },
          });
        }
        if (name === "app_profiles") {
          return Response.json(options.noProfile ? [] : [{
            role: options.profileRole || "manager",
            display_name: "Pessoa",
            disabled: true,
            organization_id: options.profileOrg === undefined ? orgA : options.profileOrg,
          }]);
        }
        if (name === "organizations") return Response.json([{ name: "Organização A" }]);
        if (name === "user_devices") {
          const ids = options.assignments || [10, 20, 10];
          const offset = Number(url.searchParams.get("offset"));
          const limit = Number(url.searchParams.get("limit"));
          return Response.json(ids.slice(offset, offset + limit)
            .map((id) => ({ traccar_device_id: id })));
        }
        if (name === "action_audit") {
          const targetFilter = `user_id.eq.${target},and(entity_type.eq.user,entity_id.eq.${target})`;
          const visibility = `organization_id.in.(${orgA},${orgChild}),and(user_id.eq.${ownerId},organization_id.is.null)`;
          assert.equal(url.searchParams.get("or"), user.role === "owner"
            ? `(and(or(${targetFilter}),or(${visibility})))`
            : `(${targetFilter})`);
          assert.equal(url.searchParams.get("order"), "created_at.desc");
          assert.equal(url.searchParams.get("limit"), "20");
          assert.equal(url.searchParams.get("select"), "id,action,entity_type,entity_id,user_id,created_at");
          const rows = [
            ...Array.from({ length: 25 }, (_, index) => ({
              id: index + 1,
              action: `action-${index + 1}`,
              entity_type: index === 0 ? "user" : "vehicle",
              entity_id: index === 0 ? target : "10",
              user_id: index === 0 ? ownerId : target,
              created_at: `2026-01-${String(28 - index).padStart(2, "0")}T00:00:00Z`,
              organization_id: orgA,
              details: { password: "do-not-return" },
            })),
            {
              id: 100,
              action: "outside",
              entity_type: "user",
              entity_id: target,
              user_id: target,
              created_at: "2027-01-01T00:00:00Z",
              organization_id: orgB,
              details: {},
            },
            {
              id: 101,
              action: "legacy-own",
              entity_type: "user",
              entity_id: target,
              user_id: ownerId,
              created_at: "2026-12-01T00:00:00Z",
              organization_id: null,
              details: {},
            },
            {
              id: 102,
              action: "unrelated",
              entity_type: "user",
              entity_id: ownerId,
              user_id: ownerId,
              created_at: "2028-01-01T00:00:00Z",
              organization_id: orgA,
              details: {},
            },
          ];
          const visible = rows.filter((entry) =>
            (entry.user_id === target || (entry.entity_type === "user" && entry.entity_id === target)) &&
            (user.role === "developer" || (entry.user_id === ownerId && !entry.organization_id) ||
              [orgA, orgChild].includes(entry.organization_id || "")),
          ).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 20);
          return Response.json(visible);
        }
        throw new Error(`Unexpected mock request: ${name}`);
      },
    },
  });
  const app = express();
  const setUser: RequestHandler = (_req, res, next) => {
    res.locals.appUser = user;
    next();
  };
  app.get("/api/access/users/:userId/overview", setUser,
    requireRole("developer", "owner"), requirePermission("users.manage"),
    createUserOverviewHandler({
      supabase,
      getOwnerOrganizationIds: async (id) => {
        assert.equal(id, orgA);
        return [orgA, orgChild];
      },
      getOrganizationDeviceIds: async (organizations, ids) => {
        assert.deepEqual(organizations, [orgA, orgChild]);
        return ids.filter((id) => id === 10);
      },
      getDevices: async () => {
        deviceCalls++;
        return [
          { id: 10, name: "Veículo A", extra: "do-not-return" },
          { id: 20, name: "Veículo B" },
          { id: 30, name: "Não atribuído" },
        ];
      },
    }));
  const server = app.listen(0, "localhost");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://localhost:${address.port}/api/access/users/${options.targetId || target}/overview`);
    return { status: response.status, body: await response.json(), calls, deviceCalls };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("developer receives global profile, assigned vehicles and filtered recent audit", async () => {
  const result = await requestOverview(makeUser("developer"), { profileOrg: orgB });
  assert.equal(result.status, 200);
  assert.deepEqual({ ...result.body, recentAudit: undefined }, {
    id: target, displayName: "Pessoa", email: "person@example.invalid",
    contact: "123", whatsapp: "456", role: "manager", organizationId: orgB,
    organizationName: "Organização A", disabled: true,
    vehicles: [{ id: 10, name: "Veículo A" }, { id: 20, name: "Veículo B" }],
    vehiclesRestricted: false, recentAudit: undefined,
  });
  assert.equal(result.body.recentAudit.length, 20);
  assert.equal(result.body.recentAudit[0].action, "outside");
  assert.ok(result.body.recentAudit.some((entry: { action: string }) => entry.action === "action-1"));
  assert.doesNotMatch(JSON.stringify(result.body), /do-not-return|password|secret/);
});

test("owner sees only scoped assigned vehicles and visible audit before the limit", async () => {
  const result = await requestOverview(makeUser("owner"));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.vehicles, [{ id: 10, name: "Veículo A" }]);
  assert.equal(result.body.recentAudit.length, 20);
  assert.equal(result.body.recentAudit[0].action, "legacy-own");
  assert.ok(result.body.recentAudit.some((entry: { action: string }) => entry.action === "action-1"));
  assert.ok(!result.body.recentAudit.some((entry: { action: string }) => entry.action === "outside"));
  assert.ok(!result.body.recentAudit.some((entry: { action: string }) => entry.action === "unrelated"));
});

test("owner receives 404 for another organization, developer or missing profile", async () => {
  for (const options of [{ profileOrg: orgB }, { profileRole: "developer" }, { noProfile: true }]) {
    const result = await requestOverview(makeUser("owner"), options);
    assert.equal(result.status, 404);
    assert.ok(!result.calls.some((url) => url.pathname.includes("/auth/")));
  }
});

test("owner can view a subordinate in an existing child organization", async () => {
  const result = await requestOverview(makeUser("owner"), { profileOrg: orgChild });
  assert.equal(result.status, 200);
});

test("manager, dispatcher and an owner without users.manage receive 403", async () => {
  for (const user of [makeUser("manager"), makeUser("dispatcher"), makeUser("owner", ["audit.view"])]) {
    const result = await requestOverview(user);
    assert.equal(result.status, 403);
    assert.equal(result.calls.length, 0);
  }
});

test("missing audit or vehicle permission restricts data without making those queries", async () => {
  const result = await requestOverview(makeUser("owner", ["users.manage"]));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.recentAudit, []);
  assert.deepEqual(result.body.vehicles, []);
  assert.equal(result.body.vehiclesRestricted, true);
  assert.equal(result.deviceCalls, 0);
  assert.ok(!result.calls.some((url) => ["action_audit", "user_devices"].includes(url.pathname.split("/").pop() || "")));
});

test("assigned vehicles are paginated and scoped without truncating later pages", async () => {
  const assignments = Array.from({ length: 1001 }, (_, index) => index + 1);
  const result = await requestOverview(makeUser("owner", ["users.manage", "vehicles.view"]), { assignments });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.vehicles, [{ id: 10, name: "Veículo A" }]);
  const pages = result.calls.filter((url) => url.pathname.endsWith("/user_devices"));
  assert.deepEqual(pages.map((url) => url.searchParams.get("offset")), ["0", "1000"]);
  assert.deepEqual(result.body.recentAudit, []);
});

test("invalid and missing users return 400 and 404; dependency errors return 500", async () => {
  assert.equal((await requestOverview(makeUser("developer"), { targetId: "invalid" })).status, 400);
  assert.equal((await requestOverview(makeUser("developer"), { authStatus: 404 })).status, 404);
  assert.equal((await requestOverview(makeUser("developer"), { authStatus: 503 })).status, 500);
  assert.equal((await requestOverview(makeUser("developer"), { failTable: "action_audit" })).status, 500);
});

test("developer can see an auth user without an application profile", async () => {
  const result = await requestOverview(makeUser("developer"), { noProfile: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.role, "viewer");
  assert.equal(result.body.displayName, null);
  assert.equal(result.body.organizationId, null);
});
