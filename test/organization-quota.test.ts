import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { createOrganizationQuotaChecker } from "../src/organization-quota.js";
import type { OrganizationPlanChainRow } from "../src/organization-plans.js";

const rootA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const childA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const rootB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function row(id: string, limit: number): OrganizationPlanChainRow {
  return {
    organization_id: id, parent_id: null, organization_status: "active", depth: 0,
    plan_id: id, plan_code: "test", plan_status: "active", modules: [],
    limits: { users: limit, vehicles: limit }, cycle_detected: false,
    depth_limit_exceeded: false,
  };
}

test("quotas count the whole Admin tree without including another Admin", async () => {
  const queries: string[] = [];
  const supabase = createClient("https://example.invalid", "test", {
    global: { fetch: async (target, init) => {
      const request = new Request(target, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith("/role_preset_owner")) return Response.json(rootA);
      const filter = url.searchParams.get("organization_id") || "";
      queries.push(filter);
      assert.equal(filter.includes(rootB), false);
      const count = filter.includes(rootA) ? 2 : 1;
      return new Response(null, { status: 200, headers: { "content-range": `0-0/${count}` } });
    } },
  });
  const quota = createOrganizationQuotaChecker({
    supabase,
    getPlanChain: async () => ({
      rows: [row(childA, 10), row(rootA, 2), row(rootB, 1)],
      access: { planAssigned: true, blockedReason: null, planCode: "test", modules: [], limits: {} },
    }),
    getOwnerOrganizationIds: async (id) => {
      assert.equal(id, rootA);
      return [rootA, childA];
    },
    getOrganizationTree: async () => [childA],
  });
  assert.match((await quota(childA, "users")) || "", /Limite de users/);
  assert.match((await quota(childA, "vehicles")) || "", /Limite de vehicles/);
  assert.equal(queries.length, 4);
});
