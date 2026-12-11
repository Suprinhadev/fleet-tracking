import assert from "node:assert/strict";
import test from "node:test";
import {
  getOrganizationPlanAccess,
  getOrganizationSubtreeIds,
  isWithinOrganizationLimit,
  shouldEnforceOrganizationQuota,
  type OrganizationPlanChainRow,
  type OrganizationTreeRow,
} from "../src/organization-plans.js";

function chainRow(
  organizationId: string,
  modules: string[],
  limits: Record<string, unknown>,
  depth: number,
): OrganizationPlanChainRow {
  return {
    organization_id: organizationId,
    parent_id: depth === 0 ? "parent-id" : null,
    organization_status: "active",
    depth,
    plan_id: `plan-${organizationId}`,
    plan_code: depth === 0 ? "operacional" : "completo",
    plan_status: "active",
    modules,
    limits,
    cycle_detected: false,
    depth_limit_exceeded: false,
  };
}

test("organization plan access intersects modules and takes the tightest limits", () => {
  const access = getOrganizationPlanAccess([
    chainRow("child", ["map", "vehicles", "reports"], { vehicles: 80, exports: true }, 0),
    chainRow("parent", ["map", "vehicles"], { vehicles: 20, exports: false }, 1),
  ]);
  assert.deepEqual(access.modules, ["map", "vehicles"]);
  assert.equal(access.limits.vehicles, 20);
  assert.equal(access.limits.exports, false);
  assert.equal(access.planCode, "operacional");
  assert.equal(access.planAssigned, true);
});

test("missing or suspended plans fail closed", () => {
  const noPlan = chainRow("child", ["map"], {}, 0);
  noPlan.plan_id = null;
  noPlan.plan_code = null;
  noPlan.plan_status = null;
  assert.equal(getOrganizationPlanAccess([noPlan]).blockedReason, "no_plan");

  const suspended = chainRow("parent", ["map"], {}, 0);
  suspended.organization_status = "suspended";
  assert.equal(getOrganizationPlanAccess([suspended]).blockedReason, "suspended");
});

test("suspending an organization blocks access for active descendants", () => {
  const child = chainRow("child", ["map"], {}, 0);
  const parent = chainRow("parent", ["map"], {}, 1);
  parent.organization_status = "suspended";

  const access = getOrganizationPlanAccess([child, parent]);

  assert.equal(access.planAssigned, false);
  assert.equal(access.blockedReason, "suspended");
});

test("invalid hierarchy fails closed", () => {
  const row = chainRow("child", ["map"], {}, 0);
  row.cycle_detected = true;
  assert.equal(getOrganizationPlanAccess([row]).blockedReason, "invalid_hierarchy");
});

test("quota checks require a configured limit and reject exceeding it", () => {
  assert.equal(isWithinOrganizationLimit(4, 1, 5), true);
  assert.equal(isWithinOrganizationLimit(5, 1, 5), false);
  assert.equal(isWithinOrganizationLimit(0, 1, undefined), false);
});

test("owner quotas are enforced while developer quotas remain unrestricted", () => {
  assert.equal(shouldEnforceOrganizationQuota("owner"), true);
  assert.equal(shouldEnforceOrganizationQuota("developer"), false);
  assert.equal(shouldEnforceOrganizationQuota("manager"), false);
});

test("tree scope includes all descendant organizations but excludes unrelated trees", () => {
  const tree: OrganizationTreeRow[] = [
    { organization_id: "root", parent_id: null, depth: 0, depth_limit_exceeded: false },
    { organization_id: "child", parent_id: "root", depth: 1, depth_limit_exceeded: false },
    { organization_id: "grandchild", parent_id: "child", depth: 2, depth_limit_exceeded: false },
    { organization_id: "other", parent_id: null, depth: 0, depth_limit_exceeded: false },
  ];
  assert.deepEqual(
    getOrganizationSubtreeIds("root", tree).sort(),
    ["child", "grandchild", "root"],
  );
});
