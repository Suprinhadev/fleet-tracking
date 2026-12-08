import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";

process.env.TRACCAR_API_URL ||= "https://example.invalid";
process.env.TRACCAR_EMAIL ||= "test@example.invalid";
process.env.TRACCAR_PASSWORD ||= "test";
process.env.SUPABASE_URL = "https://example.invalid";
process.env.SUPABASE_ANON_KEY ||= "test";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test";

test("bearer authentication rejects disabled and deleted accounts, but accepts expired blocks", async () => {
  const originalFetch = globalThis.fetch;
  const profile: Record<string, unknown> = {
    role: "developer", display_name: "Test", disabled: false, organization_id: null,
    blocked_until: null, deleted_at: null, session_revoked_at: null,
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "example.invalid") return originalFetch(input, init);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    if (url.pathname.endsWith("/app_profiles")) return Response.json([profile]);
    if (url.pathname.endsWith("/user_devices")) return Response.json([]);
    if (url.pathname.endsWith("/user_permissions")) return Response.json([]);
    if (url.pathname.endsWith("/app_sessions")) {
      return Response.json(init?.method === "POST" ? null : []);
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  const { requireUser } = await import("../src/auth.js");
  const app = express();
  app.get("/protected", requireUser, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const request = (issuedAt = Math.floor(Date.now() / 1000)) => {
    const claims = Buffer.from(JSON.stringify({
      iat: issuedAt, session_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    })).toString("base64url");
    return originalFetch(`http://127.0.0.1:${port}/protected`, {
      headers: { Authorization: `Bearer header.${claims}.signature` },
    });
  };
  try {
    assert.equal((await request()).status, 200);
    profile.disabled = true;
    assert.equal((await request()).status, 403);
    profile.blocked_until = "2020-01-01T00:00:00Z";
    assert.equal((await request()).status, 200);
    assert.equal((await request(Date.parse("2019-12-31T23:59:59Z") / 1000)).status, 401);
    profile.deleted_at = "2020-01-01T00:00:00Z";
    assert.equal((await request()).status, 403);
  } finally {
    server.closeAllConnections();
    server.close();
    globalThis.fetch = originalFetch;
  }
});

test("authentication inherits role presets only when no individual permission row exists", async () => {
  const originalFetch = globalThis.fetch;
  let override = false;
  let presetLookups = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "example.invalid") return originalFetch(input, init);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    if (url.pathname.endsWith("/app_profiles")) return Response.json([{
      role: "manager", display_name: "Test", disabled: false,
      organization_id: "11111111-1111-4111-8111-111111111111",
      blocked_until: null, deleted_at: null, session_revoked_at: null,
    }]);
    if (url.pathname.endsWith("/user_devices")) return Response.json([]);
    if (url.pathname.endsWith("/user_permissions")) return Response.json(override
      ? [{ permissions: ["vehicles.view"], sensitive_permissions: [], playback_max_days: 0 }]
      : []);
    if (url.pathname.endsWith("/rpc/get_organization_plan_chain")) return Response.json([{
      organization_id: "11111111-1111-4111-8111-111111111111", parent_id: null,
      organization_status: "active", depth: 0, plan_id: "plan", plan_code: "test",
      plan_status: "active", modules: ["map", "vehicles", "trips"], limits: {},
      cycle_detected: false, depth_limit_exceeded: false,
    }]);
    if (url.pathname.endsWith("/rpc/get_role_permission_preset")) {
      presetLookups++;
      return Response.json({
        organizationId: "11111111-1111-4111-8111-111111111111",
        source: "organization", permissions: ["map.view", "trips.view", "alerts.view"],
      });
    }
    if (url.pathname.endsWith("/app_sessions")) return Response.json(init?.method === "POST" ? null : []);
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  const { requireUser } = await import("../src/auth.js");
  const app = express();
  app.get("/protected", requireUser, (_req, res) => res.json(res.locals.appUser.effectivePermissions));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const claims = Buffer.from(JSON.stringify({
    iat: Math.floor(Date.now() / 1000), session_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  })).toString("base64url");
  const request = () => originalFetch(`http://127.0.0.1:${port}/protected`, {
    headers: { Authorization: `Bearer header.${claims}.signature` },
  });
  try {
    assert.deepEqual(await (await request()).json(), ["map.view", "trips.view"]);
    assert.equal(presetLookups, 1);
    override = true;
    assert.deepEqual(await (await request()).json(), ["vehicles.view"]);
    assert.equal(presetLookups, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    globalThis.fetch = originalFetch;
  }
});
