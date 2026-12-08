import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type Response as ExpressResponse } from "express";
import { createClient } from "@supabase/supabase-js";
import type { AppUser } from "../src/auth.js";
import { getAccountLifecycleFields, getAccountStatus } from "../src/account-status.js";
import { addPendingDeletionFlags, createAccountLifecycleHandlers } from "../src/account-lifecycle-routes.js";
import { addLiveClient, invalidateLiveClientsForUser, removeLiveClient } from "../src/live.js";

const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const targetId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const org = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const requestId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const reviewerId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function actor(role: AppUser["role"]): AppUser {
  return {
    id: actorId, role, displayName: "Admin", disabled: false, organizationId: org,
    deviceIds: [], effectivePermissions: ["users.manage", "map.view"], playbackMaxDays: 0,
    planCode: null, planLimits: {}, sessionRevokedAt: null, planAssigned: true,
    accessBlockedReason: null,
  };
}

function setup(role: AppUser["role"] = "owner") {
  const profile: Record<string, unknown> = {
    role: "manager", organization_id: org, disabled: false, blocked_until: null, deleted_at: null,
  };
  const bans: string[] = [];
  const actions: string[] = [];
  const audits: Array<{ actor: string; target: string; reason: string | null }> = [];
  let deletionRequest: Record<string, unknown> | null = null;
  let failAuth = false;
  let failSessions = false;
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const method = init?.method || "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.pathname.endsWith("/rpc/apply_account_lifecycle")) {
          Object.assign(profile, {
            disabled: body.p_action === "block" || body.p_action === "delete",
            blocked_until: body.p_action === "block" ? body.p_until : null,
            ...(body.p_action === "delete" ? {
              deleted_at: body.p_at, deleted_by: body.p_actor, deletion_reason: body.p_reason,
            } : body.p_action === "restore" ? {
              deleted_at: null, deleted_by: null, deletion_reason: null,
            } : {}),
          });
          actions.push(`user_${{ block: "blocked", unblock: "unblocked", delete: "deleted", restore: "restored" }[body.p_action as "block" | "unblock" | "delete" | "restore"]}`);
          audits.push({ actor: body.p_actor, target: body.p_target, reason: body.p_reason });
          return Response.json(true);
        }
        if (url.pathname.endsWith("/rpc/create_user_deletion_request")) {
          if (deletionRequest?.status === "pending") return Response.json({ code: "23505" }, { status: 409 });
          deletionRequest = { id: requestId, requested_by: body.p_actor, target_user_id: body.p_target, reason: body.p_reason, status: "pending" };
          actions.push("user_deletion_requested");
          audits.push({ actor: body.p_actor, target: body.p_target, reason: body.p_reason });
          return Response.json(requestId);
        }
        if (url.pathname.endsWith("/rpc/review_user_deletion_request")) {
          if (!deletionRequest || deletionRequest.status !== "pending") return Response.json(null);
          deletionRequest.status = body.p_approve ? "approved" : "rejected";
          actions.push(body.p_approve ? "user_deletion_approved" : "user_deletion_rejected");
          audits.push({ actor: body.p_actor, target: targetId, reason: String(deletionRequest.reason) });
          if (body.p_approve) Object.assign(profile, {
            disabled: true, blocked_until: null, deleted_at: body.p_at,
            deleted_by: body.p_actor, deletion_reason: deletionRequest.reason,
          });
          return Response.json({ targetUserId: targetId, reason: deletionRequest.reason });
        }
        if (url.pathname.endsWith("/user_deletion_requests")) {
          return Response.json(deletionRequest?.status === "pending" ? [deletionRequest] : []);
        }
        if (url.pathname.endsWith("/app_profiles")) {
          if (method === "PATCH") Object.assign(profile, body);
          return Response.json(method === "PATCH" ? null : [profile]);
        }
        if (url.pathname.endsWith("/app_sessions")) {
          return failSessions ? Response.json({ message: "session error" }, { status: 500 }) : Response.json(null);
        }
        if (url.pathname.includes("/auth/v1/admin/users/")) {
          bans.push(body.ban_duration);
          return failAuth ? Response.json({ message: "auth error" }, { status: 500 }) : Response.json({ id: targetId });
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      },
    },
  });
  const handlers = createAccountLifecycleHandlers({
    supabase,
    invalidateLive: invalidateLiveClientsForUser,
  });
  const app = express();
  app.use(express.json());
  let currentActor = actor(role);
  app.use((_req, res, next) => { res.locals.appUser = currentActor; next(); });
  for (const action of ["block", "unblock", "delete", "restore"] as const) {
    app.post(`/api/access/users/:userId/${action}`, handlers[action]);
  }
  app.get("/api/access/deletion-requests", handlers.listRequests);
  app.post("/api/access/deletion-requests/:requestId/approve", handlers.approveRequest);
  app.post("/api/access/deletion-requests/:requestId/reject", handlers.rejectRequest);
  const server = app.listen(0, "127.0.0.1");
  return {
    profile, bans, actions, audits, server,
    setActor: (user: AppUser) => { currentActor = user; },
    failAuth: (value: boolean) => { failAuth = value; },
    failSessions: (value: boolean) => { failSessions = value; },
    async request(action: string, body: unknown = {}, id = targetId) {
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
      const port = (server.address() as AddressInfo).port;
      const result = await fetch(`http://127.0.0.1:${port}/api/access/users/${id}/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: result.status, body: await result.json() };
    },
    async review(action: "approve" | "reject") {
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
      const port = (server.address() as AddressInfo).port;
      const result = await fetch(`http://127.0.0.1:${port}/api/access/deletion-requests/${requestId}/${action}`, { method: "POST" });
      return { status: result.status, body: await result.json() };
    },
    async listRequests() {
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
      const port = (server.address() as AddressInfo).port;
      const result = await fetch(`http://127.0.0.1:${port}/api/access/deletion-requests`);
      return { status: result.status, body: await result.json() };
    },
    close() { server.closeAllConnections(); server.close(); },
  };
}

test("effective status prioritizes deletion and automatically expires temporary blocks", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(getAccountStatus({ disabled: true }, now), "disabled");
  assert.equal(getAccountStatus({ disabled: true, blocked_until: "2026-01-01T00:00:01Z" }, now), "disabled");
  assert.equal(getAccountStatus({ disabled: true, blocked_until: "2026-01-01T00:00:00Z" }, now), "active");
  assert.equal(getAccountStatus({ disabled: true, blocked_until: "invalid" }, now), "disabled");
  assert.equal(getAccountStatus({ disabled: false, deleted_at: "2026-01-01T00:00:00Z" }, now), "deleted");
});

test("user list lifecycle fields preserve deletion metadata and expose the effective status", () => {
  assert.deepEqual(getAccountLifecycleFields({
    disabled: true, blocked_until: "2020-01-01T00:00:00Z",
    deleted_at: null, deleted_by: null, deletion_reason: null,
  }), {
    status: "active", disabled: false, blockedUntil: "2020-01-01T00:00:00Z",
    deletedAt: null, deletedBy: null, deletionReason: null,
  });
  assert.deepEqual(getAccountLifecycleFields({
    disabled: true, deleted_at: "2026-01-01T00:00:00Z",
    deleted_by: actorId, deletion_reason: "Conta removida",
  }), {
    status: "deleted", disabled: true, blockedUntil: null,
    deletedAt: "2026-01-01T00:00:00Z", deletedBy: actorId, deletionReason: "Conta removida",
  });
});

test("pending deletion lookup only queries visible users and does not expose request details", async () => {
  const queriedIds: string[][] = [];
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        assert.equal(url.pathname, "/rest/v1/user_deletion_requests");
        assert.equal(url.searchParams.get("select"), "target_user_id");
        assert.equal(url.searchParams.get("status"), "eq.pending");
        const filter = url.searchParams.get("target_user_id");
        assert.ok(filter?.startsWith("in.(") && filter.endsWith(")"));
        queriedIds.push(filter.slice(4, -1).split(","));
        return Response.json([{ target_user_id: targetId }], { headers: { "Content-Range": "0-0/1" } });
      },
    },
  });
  assert.deepEqual(await addPendingDeletionFlags(supabase, [
    { id: targetId, role: "viewer" }, { id: actorId, role: "manager" },
  ]), [
    { id: targetId, role: "viewer", deletionRequestPending: true },
    { id: actorId, role: "manager", deletionRequestPending: false },
  ]);
  assert.deepEqual(queriedIds, [[targetId, actorId]]);
  assert.deepEqual(await addPendingDeletionFlags(supabase, []), []);
  assert.equal(queriedIds.length, 1);
});

test("pending deletion lookup fails closed when the database fails or returns an out-of-scope target", async () => {
  for (const response of [
    Response.json({ message: "database error" }, { status: 500 }),
    Response.json([{ target_user_id: actorId }], { headers: { "Content-Range": "0-0/1" } }),
    Response.json([{ target_user_id: targetId }], { headers: { "Content-Range": "0-0/2" } }),
  ]) {
    const supabase = createClient("https://example.invalid", "test", {
      global: { fetch: async () => response },
    });
    await assert.rejects(addPendingDeletionFlags(supabase, [{ id: targetId }]));
  }
});

for (const role of ["developer"] as const) {
  test(`${role} can block, unblock, delete and restore within scope`, async () => {
    const app = setup(role);
    const live = new EventEmitter() as ExpressResponse;
    const messages: string[] = [];
    let ended = false;
    live.write = ((message: string) => { messages.push(message); return true; }) as ExpressResponse["write"];
    live.end = (() => { ended = true; return live; }) as ExpressResponse["end"];
    addLiveClient(live, { ...actor("manager"), id: targetId });
    try {
      assert.equal((await app.request("block", { blockedUntil: null })).status, 200);
      assert.equal(app.profile.disabled, true);
      assert.equal(app.bans[0], "876000h");
      assert.equal(ended, true);
      assert.deepEqual(JSON.parse(messages[0].slice(6)), { accessRevoked: true });
      assert.equal((await app.request("unblock")).status, 200);
      assert.equal(app.bans[1], "none");
      const until = new Date(Date.now() + 3_600_000).toISOString();
      assert.equal((await app.request("block", { blockedUntil: until })).status, 200);
      assert.equal(app.profile.blocked_until, until);
      assert.ok(Number.parseFloat(app.bans[2]) > 0.99 && Number.parseFloat(app.bans[2]) <= 1);
      assert.equal((await app.request("delete", { reason: "Conta removida" })).status, 200);
      assert.ok(app.profile.deleted_at);
      assert.equal(app.profile.deleted_by, actorId);
      assert.equal((await app.request("unblock")).status, 409);
      assert.equal((await app.request("restore", { reason: "Conta recuperada" })).status, 200);
      assert.equal(app.profile.deleted_at, null);
      assert.equal(app.profile.disabled, false);
      assert.equal(app.bans.at(-1), "none");
      assert.deepEqual(app.actions, ["user_blocked", "user_unblocked", "user_blocked", "user_deleted", "user_restored"]);
    } finally { removeLiveClient(live); app.close(); }
  });
}

test("rejects self-blocking, owner privilege escalation and invalid expiry", async () => {
  const app = setup();
  try {
    assert.equal((await app.request("block", { blockedUntil: null }, actorId)).status, 403);
    assert.equal((await app.request("delete", { reason: "Conta removida" }, actorId)).status, 403);
    app.profile.role = "developer";
    assert.equal((await app.request("delete", { reason: "Conta removida" })).status, 403);
    app.profile.role = "manager";
    app.profile.organization_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    assert.equal((await app.request("block", { blockedUntil: null })).status, 403);
    assert.equal((await app.request("restore", { reason: "Conta recuperada" })).status, 403);
    app.profile.organization_id = org;
    assert.equal((await app.request("block", { blockedUntil: "2020-01-01T00:00:00Z" })).status, 400);
    assert.equal(app.bans.length, 0);
  } finally { app.close(); }
});

for (const role of ["owner", "manager"] as const) {
  for (const outcome of ["approve", "reject"] as const) {
    test(`${role} requests deletion and developer can ${outcome}`, async () => {
      const app = setup(role);
      app.profile.role = "viewer";
      try {
        assert.equal((await app.request("delete")).status, 400);
        assert.equal((await app.request("delete", { reason: "Conta removida" })).status, 202);
        assert.equal(app.profile.deleted_at, null);
        assert.deepEqual(app.bans, []);
        assert.equal((await app.listRequests()).status, 403);
        assert.equal((await app.request("delete", { reason: "Conta removida" })).status, 409);
        assert.equal((await app.review(outcome)).status, 403);
        app.setActor({ ...actor("developer"), id: reviewerId });
        assert.equal((await app.listRequests()).body.length, 1);
        assert.equal((await app.review(outcome)).status, 200);
        assert.equal(Boolean(app.profile.deleted_at), outcome === "approve");
        assert.deepEqual(app.actions, ["user_deletion_requested", `user_deletion_${outcome === "approve" ? "approved" : "rejected"}`]);
        assert.deepEqual(app.audits, [
          { actor: actorId, target: targetId, reason: "Conta removida" },
          { actor: reviewerId, target: targetId, reason: "Conta removida" },
        ]);
        assert.equal(app.bans.length, outcome === "approve" ? 1 : 0);
        assert.equal((await app.review(outcome)).status, 409);
      } finally { app.close(); }
    });
  }
}

test("assigned permission enables lower-role disabling but not management of peers or owners", async () => {
  const app = setup("manager");
  try {
    assert.equal((await app.request("block", { blockedUntil: null })).status, 403);
    app.profile.role = "viewer";
    assert.equal((await app.request("block", { blockedUntil: null })).status, 200);
    const withoutPermission = actor("manager");
    withoutPermission.effectivePermissions = [];
    app.setActor(withoutPermission);
    assert.equal((await app.request("unblock")).status, 403);
  } finally { app.close(); }
});

test("only developer restores and delete and restore require reasons", async () => {
  const app = setup("developer");
  try {
    assert.equal((await app.request("delete")).status, 400);
    assert.equal((await app.request("delete", { reason: "Conta removida" })).status, 200);
    assert.equal((await app.request("restore")).status, 400);
    app.setActor(actor("owner"));
    assert.equal((await app.request("restore", { reason: "Conta recuperada" })).status, 403);
    app.setActor(actor("developer"));
    assert.equal((await app.request("restore", { reason: "Conta recuperada" })).status, 200);
    assert.deepEqual(app.audits, [
      { actor: actorId, target: targetId, reason: "Conta removida" },
      { actor: actorId, target: targetId, reason: "Conta recuperada" },
    ]);
  } finally { app.close(); }
});

test("reports partial failures and permits a retry after an Auth or session error", async () => {
  const app = setup();
  try {
    app.failAuth(true);
    const result = await app.request("block", { blockedUntil: null });
    assert.equal(result.status, 502);
    assert.equal(result.body.authBanFailed, true);
    assert.equal(app.profile.disabled, true);
    app.failAuth(false);
    app.failSessions(true);
    const retry = await app.request("block", { blockedUntil: null });
    assert.equal(retry.status, 502);
    assert.equal(retry.body.sessionRevocationFailed, true);
    app.failSessions(false);
    assert.equal((await app.request("block", { blockedUntil: null })).status, 200);
    app.failAuth(true);
    const failedUnblock = await app.request("unblock");
    assert.equal(failedUnblock.status, 502);
    assert.equal(failedUnblock.body.authBanFailed, true);
    assert.equal(app.profile.disabled, false);
    app.failAuth(false);
    assert.equal((await app.request("unblock")).status, 200);
  } finally { app.close(); }
});
