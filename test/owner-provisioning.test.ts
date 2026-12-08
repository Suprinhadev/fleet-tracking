import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { provisionOwner } from "../src/owner-provisioning.js";

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const organizationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const input = {
  actorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  email: "owner@example.invalid",
  password: "example-password",
  displayName: "Admin A",
  planId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};

function setup(mode: "success" | "sql-error" | "unknown" | "cleanup-error" | "no-plan" | "occupied" | "race") {
  const calls: string[] = [];
  const supabase = createClient("https://example.invalid", "test", {
    global: {
      fetch: async (target, init) => {
        const request = new Request(target, init);
        const path = new URL(request.url).pathname;
        calls.push(`${request.method} ${path}`);
        if (path.endsWith("/plans")) {
          return Response.json(mode === "no-plan" ? [] : [{ id: input.planId }]);
        }
        if (path.endsWith("/admin/users") && request.method === "POST") {
          return Response.json({ id: userId, email: input.email });
        }
        if (path.endsWith("/rpc/can_provision_existing_owner")) {
          return Response.json(mode !== "occupied");
        }
        if (path.endsWith("/rpc/provision_owner_organization") ||
            path.endsWith("/rpc/provision_existing_owner")) {
          if (mode === "unknown") return Response.json({ message: "gateway failure" }, { status: 503 });
          if (mode === "race") return Response.json({ code: "P0001", message: "occupied" }, { status: 409 });
          if (mode === "sql-error" || mode === "cleanup-error") {
            return Response.json({ code: "23505", message: "constraint" }, { status: 409 });
          }
          return Response.json(organizationId);
        }
        if (path.endsWith(`/admin/users/${userId}`) && request.method === "GET") {
          return Response.json({ id: userId, email: input.email });
        }
        if (path.endsWith(`/admin/users/${userId}`) && request.method === "DELETE") {
          return mode === "cleanup-error"
            ? Response.json({ message: "cleanup failed" }, { status: 500 })
            : Response.json({});
        }
        throw new Error(`Unexpected request: ${request.method} ${path}`);
      },
    },
  });

  return { supabase, calls };
}

test("existing root owner creation is prechecked and provisioned transactionally", async () => {
  const { planId: _plan, ...existing } = input;
  const request = { ...existing, organizationId, deviceIds: [10] };
  const valid = setup("success");
  const result = await provisionOwner(valid.supabase, request);
  assert.equal(result.status, 201);
  assert.equal(result.body.organizationId, organizationId);
  assert.deepEqual(result.body.deviceIds, [10]);
  assert.deepEqual(valid.calls.map((call) => call.split("/").pop()), [
    "can_provision_existing_owner", "users", "provision_existing_owner",
  ]);
  const occupied = setup("occupied");
  assert.equal((await provisionOwner(occupied.supabase, request)).status, 409);
  assert.equal(occupied.calls.length, 1);
  const race = setup("race");
  assert.equal((await provisionOwner(race.supabase, request)).status, 409);
  assert.ok(race.calls.some((call) => call.startsWith("DELETE ")));
});

test("owner provisioning validates the plan before creating Auth, then provisions the database", async () => {
  const { supabase, calls } = setup("success");
  const result = await provisionOwner(supabase, input);
  assert.equal(result.status, 201);
  assert.equal(result.body.organizationId, organizationId);
  assert.deepEqual(calls.map((call) => call.split("/").pop()), [
    "plans", "users", "provision_owner_organization",
  ]);
  const invalid = setup("no-plan");
  assert.equal((await provisionOwner(invalid.supabase, input)).status, 400);
  assert.equal(invalid.calls.length, 1);
});

test("owner provisioning compensates confirmed SQL failures, but not uncertain outcomes", async () => {
  for (const [mode, shouldDelete] of [
    ["sql-error", true], ["cleanup-error", true], ["unknown", false],
  ] as const) {
    const { supabase, calls } = setup(mode);
    const result = await provisionOwner(supabase, input);
    assert.ok(result.status >= 500);
    assert.equal(calls.some((call) => call.startsWith("DELETE ")), shouldDelete);
    assert.equal(Boolean(result.body.partial), mode !== "sql-error");
  }
});
