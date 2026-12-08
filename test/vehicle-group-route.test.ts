import assert from "node:assert/strict";
import test from "node:test";
import express, { type RequestHandler } from "express";
import type { AddressInfo } from "node:net";
import type { AppUser } from "../src/auth.js";
import {
  createVehicleGroupHandlers,
  type VehicleGroupMember,
  type VehicleGroupRecord,
} from "../src/vehicle-group-routes.js";

const organizationA = "11111111-1111-4111-8111-111111111111";
const organizationAChild = "11111111-1111-4111-8111-111111111112";
const organizationB = "22222222-2222-4222-8222-222222222222";
const groupAId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const groupBId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeUser(
  role: AppUser["role"],
  organizationId: string | null,
  deviceIds: number[] = [],
): AppUser {
  return {
    id: `${role}-user`,
    role,
    displayName: role,
    disabled: false,
    organizationId,
    deviceIds,
    effectivePermissions: [],
    playbackMaxDays: 0,
    planCode: null,
    planLimits: {},
    sessionRevokedAt: null,
    planAssigned: true,
    accessBlockedReason: null,
  };
}

function makeGroup(
  id: string,
  organizationId: string,
  deviceIds: number[] = [],
): VehicleGroupRecord {
  return {
    id,
    organization_id: organizationId,
    name: `Group ${id}`,
    description: null,
    vehicle_group_members: deviceIds.map((deviceId) => ({
      group_id: id,
      traccar_device_id: deviceId,
    })),
  };
}

function makeStore(initialGroups: VehicleGroupRecord[] = []) {
  const groups = structuredClone(initialGroups);
  let createdGroupNumber = 0;

  const store = {
    async list(organizationIds: string[] | null, organizationId?: string) {
      return structuredClone(groups.filter((group) =>
        (!organizationIds || organizationIds.includes(group.organization_id)) &&
        (!organizationId || organizationId === group.organization_id),
      ));
    },
    async get(groupId: string) {
      const group = groups.find((candidate) => candidate.id === groupId);
      return group ? structuredClone(group) : null;
    },
    async findMembers(deviceIds: number[]): Promise<VehicleGroupMember[]> {
      const requestedIds = new Set(deviceIds);
      return groups.flatMap((group) =>
        (group.vehicle_group_members || [])
          .filter((member) => requestedIds.has(member.traccar_device_id))
          .map((member) => ({ ...member, group_id: group.id })),
      );
    },
    async create(input: {
      organization_id: string;
      name: string;
      description: string | null;
    }) {
      if (groups.some((group) =>
        group.organization_id === input.organization_id &&
        group.name === input.name,
      )) {
        throw { code: "23505" };
      }
      createdGroupNumber++;
      const group = {
        ...input,
        id: `cccccccc-cccc-4ccc-8ccc-${createdGroupNumber.toString().padStart(12, "0")}`,
        vehicle_group_members: [],
      };
      groups.push(group);
      return structuredClone(group);
    },
    async addMembers(groupId: string, _organizationId: string, deviceIds: number[]) {
      const group = groups.find((candidate) => candidate.id === groupId);
      assert.ok(group);
      const existingMembers = await store.findMembers(deviceIds);
      if (existingMembers.length) throw { code: "23505" };
      group.vehicle_group_members ||= [];
      group.vehicle_group_members.push(...deviceIds.map((deviceId) => ({
        group_id: groupId,
        traccar_device_id: deviceId,
      })));
    },
    async removeMembers(groupId: string, deviceIds: number[]) {
      const group = groups.find((candidate) => candidate.id === groupId);
      if (!group) return;
      const removedIds = new Set(deviceIds);
      group.vehicle_group_members = (group.vehicle_group_members || [])
        .filter((member) => !removedIds.has(member.traccar_device_id));
    },
    async delete(groupId: string) {
      const groupIndex = groups.findIndex((group) => group.id === groupId);
      if (groupIndex >= 0) groups.splice(groupIndex, 1);
    },
    async update(groupId: string, values: Record<string, unknown>) {
      const group = groups.find((candidate) => candidate.id === groupId);
      if (!group) return null;
      Object.assign(group, values);
      return structuredClone(group);
    },
  };

  return { store, groups };
}

type AuditEntry = {
  action: string;
  entityType: string;
  entityId: string | number | null;
  userId: string;
  details?: Record<string, unknown>;
  organizationId?: string | null;
};

function makeDependencies(
  store: ReturnType<typeof makeStore>["store"],
  auditEntries: AuditEntry[],
) {
  const deviceOrganizationIds = new Map<number, string>([
    [10, organizationA],
    [11, organizationAChild],
    [12, organizationA],
    [20, organizationB],
  ]);
  const organizationTree = (organizationId: string): string[] => {
    if (organizationId === organizationA) return [organizationA, organizationAChild];
    if (organizationId === organizationAChild) return [organizationAChild];
    if (organizationId === organizationB) return [organizationB];
    return [];
  };

  return {
    store,
    async getOrganizationScope(user: AppUser) {
      if (user.role === "developer") return null;
      return user.organizationId ? organizationTree(user.organizationId) : [];
    },
    async getOrganizationTree(organizationId: string) {
      return organizationTree(organizationId);
    },
    async getOrganizationDeviceIds(organizationIds: string[], deviceIds: number[]) {
      const allowedOrganizations = new Set(organizationIds);
      return deviceIds.filter((deviceId) =>
        allowedOrganizations.has(deviceOrganizationIds.get(deviceId) || ""),
      );
    },
    async getAccessibleDeviceIds(
      user: AppUser,
      organizationIds: string[] | null,
      deviceIds: number[],
    ) {
      if (user.role === "developer") return deviceIds;
      const allowedOrganizations = new Set(organizationIds || []);
      return deviceIds.filter((deviceId) =>
        allowedOrganizations.has(deviceOrganizationIds.get(deviceId) || "") &&
        (user.role === "owner" || user.deviceIds.includes(deviceId)),
      );
    },
    async auditAction(
      action: string,
      entityType: string,
      entityId: string | number | null,
      userId: string,
      details?: Record<string, unknown>,
      organizationId?: string | null,
    ) {
      auditEntries.push({
        action,
        entityType,
        entityId,
        userId,
        details,
        organizationId,
      });
    },
  };
}

async function requestRoute(
  user: AppUser,
  handlers: ReturnType<typeof createVehicleGroupHandlers>,
  method: "GET" | "POST" | "PUT",
  routePattern: string,
  requestPath: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const app = express();
  app.use(express.json());
  const setTestUser: RequestHandler = (_req, res, next) => {
    res.locals.appUser = user;
    res.locals.authUser = { id: user.id };
    next();
  };
  app.use(setTestUser);
  app.get("/api/groups", handlers.list);
  app.get("/api/groups/:groupId", handlers.get);
  app.post("/api/groups", handlers.create);
  app.put("/api/groups/:groupId", handlers.update);
  app.put("/api/groups/:groupId/devices", handlers.replaceDevices);

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}${requestPath}`,
      {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      },
    );
    const responseBody = response.status === 204
      ? undefined
      : await response.json();
    return { status: response.status, body: responseBody };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("Admin A and B cannot read or modify each other's groups", async () => {
  const { store } = makeStore([
    makeGroup(groupAId, organizationA, [10]),
    makeGroup(groupBId, organizationB, [20]),
  ]);
  const handlers = createVehicleGroupHandlers(makeDependencies(store, []));
  for (const [own, other, ownGroup, otherGroup] of [
    [organizationA, organizationB, groupAId, groupBId],
    [organizationB, organizationA, groupBId, groupAId],
  ] as const) {
    const user = makeUser("owner", own);
    const list = await requestRoute(user, handlers, "GET", "/api/groups", "/api/groups");
    assert.equal(list.status, 200);
    assert.deepEqual((list.body as VehicleGroupRecord[]).map((group) => group.id), [ownGroup]);
    assert.equal((await requestRoute(user, handlers, "GET", "/api/groups/:groupId",
      `/api/groups/${otherGroup}`)).status, 403);
    assert.equal((await requestRoute(user, handlers, "PUT", "/api/groups/:groupId",
      `/api/groups/${otherGroup}`, { name: "Cross" })).status, 403);
    assert.equal((await requestRoute(user, handlers, "POST", "/api/groups", "/api/groups",
      { name: "Cross", organizationId: other, deviceIds: [] })).status, 403);
  }
});

test("owner creates a group with descendant-organization vehicles and audit scope", async () => {
  const state = makeStore();
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("owner", organizationA, [11]),
    handlers,
    "POST",
    "/api/groups",
    "/api/groups",
    {
      organizationId: organizationAChild,
      name: "  Remote sites  ",
      deviceIds: [11, 11],
    },
  );

  assert.equal(result.status, 201);
  assert.equal(state.groups.length, 1);
  assert.deepEqual(
    state.groups[0].vehicle_group_members?.map((member) => member.traccar_device_id),
    [11],
  );
  assert.deepEqual(auditEntries.map(({ action, organizationId }) => ({
    action,
    organizationId,
  })), [{
    action: "vehicle_group_created",
    organizationId: organizationAChild,
  }]);
});

test("owner cannot assign a vehicle outside the organization tree", async () => {
  const state = makeStore();
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("owner", organizationA, [10]),
    handlers,
    "POST",
    "/api/groups",
    "/api/groups",
    { organizationId: organizationA, name: "Invalid group", deviceIds: [20] },
  );

  assert.equal(result.status, 403);
  assert.equal(state.groups.length, 0);
  assert.equal(auditEntries.length, 0);
});

test("editing group details and members adds before removing and audits both changes", async () => {
  const state = makeStore([makeGroup(groupAId, organizationA, [10, 11])]);
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("owner", organizationA, [10, 11, 12]),
    handlers,
    "PUT",
    "/api/groups/:groupId",
    `/api/groups/${groupAId}`,
    { name: "Updated group", description: "New description", deviceIds: [11, 12] },
  );

  assert.equal(result.status, 200);
  assert.equal(state.groups[0].name, "Updated group");
  assert.deepEqual(
    state.groups[0].vehicle_group_members?.map((member) => member.traccar_device_id),
    [11, 12],
  );
  assert.deepEqual(auditEntries.map(({ action, organizationId }) => ({
    action,
    organizationId,
  })), [
    { action: "vehicle_group_updated", organizationId: organizationA },
    { action: "vehicle_group_devices_updated", organizationId: organizationA },
  ]);
});

test("group reads are restricted to organization and assigned vehicles for managers and dispatchers", async () => {
  const state = makeStore([makeGroup(groupAId, organizationA, [10, 11])]);
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );

  for (const [role, assignedDeviceId] of [
    ["manager", 10],
    ["dispatcher", 11],
  ] as const) {
    const result = await requestRoute(
      makeUser(role, organizationA, [assignedDeviceId]),
      handlers,
      "GET",
      "/api/groups",
      "/api/groups",
    );

    assert.equal(result.status, 200);
    assert.deepEqual(
      (result.body as VehicleGroupRecord[])[0].vehicle_group_members?.map(
        (member) => member.traccar_device_id,
      ),
      [assignedDeviceId],
    );
  }
});

test("group details outside the user's organization tree return 403", async () => {
  const state = makeStore([makeGroup(groupBId, organizationB, [20])]);
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("owner", organizationA, [10, 11]),
    handlers,
    "GET",
    "/api/groups/:groupId",
    `/api/groups/${groupBId}`,
  );

  assert.equal(result.status, 403);
});

test("membership conflict returns 409 without changing the existing group", async () => {
  const state = makeStore([
    makeGroup(groupAId, organizationA, [10]),
    makeGroup(groupBId, organizationA, [11]),
  ]);
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("owner", organizationA, [10, 11]),
    handlers,
    "PUT",
    "/api/groups/:groupId/devices",
    `/api/groups/${groupAId}/devices`,
    { deviceIds: [11] },
  );

  assert.equal(result.status, 409);
  assert.match((result.body as { error: string }).error, /11/);
  assert.deepEqual(
    state.groups.map((group) => group.vehicle_group_members?.map(
      (member) => member.traccar_device_id,
    )),
    [[10], [11]],
  );
  assert.equal(auditEntries.length, 0);
});

test("database uniqueness race returns 409 and removes the newly created group", async () => {
  const state = makeStore([makeGroup(groupAId, organizationA, [])]);
  const originalFindMembers = state.store.findMembers;
  let lookupCount = 0;
  state.store.findMembers = async (deviceIds) => {
    lookupCount++;
    if (lookupCount === 1) return [];
    return deviceIds.map((deviceId) => ({
      traccar_device_id: deviceId,
      group_id: groupAId,
    }));
  };
  state.store.addMembers = async () => {
    throw { code: "23505" };
  };

  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("owner", organizationA, [12]),
    handlers,
    "POST",
    "/api/groups",
    "/api/groups",
    { organizationId: organizationA, name: "Concurrent group", deviceIds: [12] },
  );
  state.store.findMembers = originalFindMembers;

  assert.equal(result.status, 409);
  assert.equal(state.groups.length, 1);
  assert.equal(state.groups[0].id, groupAId);
  assert.equal(auditEntries.length, 0);
});

test("developer can list groups across organizations", async () => {
  const state = makeStore([
    makeGroup(groupAId, organizationA, [10]),
    makeGroup(groupBId, organizationB, [20]),
  ]);
  const auditEntries: AuditEntry[] = [];
  const handlers = createVehicleGroupHandlers(
    makeDependencies(state.store, auditEntries),
  );
  const result = await requestRoute(
    makeUser("developer", null),
    handlers,
    "GET",
    "/api/groups",
    "/api/groups",
  );

  assert.equal(result.status, 200);
  assert.equal((result.body as VehicleGroupRecord[]).length, 2);
});
