export type OrganizationPlanChainRow = {
  organization_id: string;
  parent_id: string | null;
  organization_status: string;
  depth: number;
  plan_id: string | null;
  plan_code: string | null;
  plan_status: string | null;
  modules: unknown;
  limits: unknown;
  cycle_detected: boolean;
  depth_limit_exceeded: boolean;
};

export type OrganizationPlanAccess = {
  planAssigned: boolean;
  blockedReason: "no_plan" | "suspended" | "invalid_hierarchy" | null;
  planCode: string | null;
  modules: string[];
  limits: Record<string, unknown>;
};

export type OrganizationTreeRow = {
  organization_id: string;
  parent_id: string | null;
  depth: number;
  depth_limit_exceeded: boolean;
};

export function getOrganizationSubtreeIds(
  rootOrganizationId: string,
  tree: OrganizationTreeRow[],
): string[] {
  const ids = new Set([rootOrganizationId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of tree) {
      if (row.parent_id && ids.has(row.parent_id) && !ids.has(row.organization_id)) {
        ids.add(row.organization_id);
        changed = true;
      }
    }
  }
  return [...ids];
}

export function getOrganizationPlanAccess(
  chain: OrganizationPlanChainRow[],
): OrganizationPlanAccess {
  if (
    chain.some((row) => row.cycle_detected || row.depth_limit_exceeded)
  ) {
    return {
      planAssigned: false,
      blockedReason: "invalid_hierarchy",
      planCode: null,
      modules: [],
      limits: {},
    };
  }
  if (chain.some((row) => row.organization_status !== "active")) {
    return {
      planAssigned: false,
      blockedReason: "suspended",
      planCode: null,
      modules: [],
      limits: {},
    };
  }
  if (
    chain.length === 0 ||
    chain.some((row) => !row.plan_id || row.plan_status !== "active")
  ) {
    return {
      planAssigned: false,
      blockedReason: "no_plan",
      planCode: null,
      modules: [],
      limits: {},
    };
  }

  const moduleSets = chain.map((row) =>
    new Set(
      Array.isArray(row.modules)
        ? row.modules.filter((module): module is string => typeof module === "string")
        : [],
    ),
  );
  const modules = [...moduleSets[0]].filter((module) =>
    moduleSets.every((moduleSet) => moduleSet.has(module)),
  );
  const limits: Record<string, unknown> = {};
  const limitKeys = new Set(chain.flatMap((row) =>
    row.limits && typeof row.limits === "object" && !Array.isArray(row.limits)
      ? Object.keys(row.limits)
      : [],
  ));

  for (const key of limitKeys) {
    const values = chain
      .map((row) =>
        row.limits && typeof row.limits === "object" && !Array.isArray(row.limits)
          ? Reflect.get(row.limits, key)
          : undefined,
      )
      .filter((value): value is number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0,
      );
    if (values.length > 0) limits[key] = Math.min(...values);
    if (chain.some((row) =>
      row.limits && typeof row.limits === "object" &&
      !Array.isArray(row.limits) && Reflect.get(row.limits, key) === false,
    )) {
      limits[key] = false;
    }
  }

  return {
    planAssigned: true,
    blockedReason: null,
    planCode: chain[0].plan_code,
    modules,
    limits,
  };
}

export function isWithinOrganizationLimit(
  currentCount: number,
  requestedCount: number,
  limit: unknown,
): boolean {
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0) {
    return false;
  }
  return Number.isSafeInteger(currentCount) &&
    Number.isSafeInteger(requestedCount) &&
    currentCount >= 0 &&
    requestedCount > 0 &&
    currentCount + requestedCount <= limit;
}

export function shouldEnforceOrganizationQuota(role: string): boolean {
  return role === "owner";
}
