import assert from "node:assert/strict";
import test from "node:test";
import {
  canViewDevice,
  canArchiveOrganization,
  canManageOrganization,
  canManageVehicleOrganizations,
  canManageUser,
  canManageAccountLifecycle,
  canAssignUserRole,
  filterLiveMessageForUser,
  filterAllowedDevices,
  filterDeviceIdsToOrganizationTree,
  getPlaybackRangeError,
  isAdministrator,
} from "../src/permissions.js";
import { getEffectivePermissions } from "../src/permissions.js";

test("only developer has global device access", () => {
  assert.equal(isAdministrator("developer"), true);
  assert.equal(canViewDevice({ role: "developer", deviceIds: [] }, 42), true);

  const owner = {
    role: "owner",
    organizationId: "root",
    organizationIds: ["root", "child"],
    deviceIds: [1, 2],
  };
  assert.equal(isAdministrator("owner"), false);
  assert.equal(canViewDevice(owner, 1), true);
  assert.equal(canViewDevice(owner, 3), false);
});

test("assigned manager can view only assigned devices", () => {
  const appUser = { role: "manager", deviceIds: [1, 7] };
  assert.equal(canViewDevice(appUser, 7), true);
  assert.equal(canViewDevice(appUser, 8), false);
});

test("one user cannot view another user's assigned device", () => {
  const userA = { role: "manager", deviceIds: [7] };
  const userB = { role: "manager", deviceIds: [8] };
  const devices = [{ id: 7, name: "A" }, { id: 8, name: "B" }];

  assert.equal(canViewDevice(userB, 7), false);
  assert.deepEqual(filterAllowedDevices(userB, devices), [{ id: 8, name: "B" }]);
  assert.equal(canViewDevice(userA, 8), false);
});

test("viewer cannot view devices outside assignments", () => {
  const appUser = { role: "viewer", deviceIds: [3] };
  assert.equal(canViewDevice(appUser, 3), true);
  assert.equal(canViewDevice(appUser, 4), false);
});

test("all non-developer roles are denied devices from another organization", () => {
  const vehicles = [
    { traccar_device_id: 1, organization_id: "root", customer_organization_id: null },
    { traccar_device_id: 2, organization_id: "child", customer_organization_id: null },
    { traccar_device_id: 3, organization_id: "unrelated", customer_organization_id: null },
  ];
  const scopedAssignments = filterDeviceIdsToOrganizationTree(
    [1, 2, 3],
    vehicles,
    ["root", "child"],
  );
  const roles = ["owner", "manager", "dispatcher", "viewer"];
  for (const role of roles) {
    assert.equal(canViewDevice({ role, deviceIds: scopedAssignments }, 1), true);
    assert.equal(canViewDevice({ role, deviceIds: scopedAssignments }, 3), false);
  }
});

test("organization tree access excludes unrelated organizations", () => {
  const owner = {
    role: "owner",
    organizationId: "root",
    organizationIds: ["root", "child"],
    deviceIds: [],
  };
  assert.equal(canManageOrganization(owner, "root"), true);
  assert.equal(canManageOrganization(owner, "child"), true);
  assert.equal(canManageOrganization(owner, "unrelated"), false);
  assert.equal(canManageOrganization({ role: "developer", deviceIds: [] }, "unrelated"), true);
});

test("owners can archive descendants but not their own organization", () => {
  const owner = {
    role: "owner",
    organizationId: "root",
    organizationIds: ["root", "child"],
    deviceIds: [],
  };
  assert.equal(canArchiveOrganization(owner, "root"), false);
  assert.equal(canArchiveOrganization(owner, "child"), true);
  assert.equal(
    canArchiveOrganization({ role: "developer", deviceIds: [] }, "root"),
    true,
  );
});

test("vehicle organization associations stay within the owner's organization tree", () => {
  const owner = {
    role: "owner",
    organizationId: "root",
    organizationIds: ["root", "child"],
    deviceIds: [],
  };
  assert.equal(canManageVehicleOrganizations(owner, "root", "child"), true);
  assert.equal(canManageVehicleOrganizations(owner, "root", "unrelated"), false);
  assert.equal(canManageVehicleOrganizations(owner, "unrelated"), false);
  assert.equal(canManageVehicleOrganizations(
    { role: "developer", deviceIds: [] },
    "unrelated",
    "another-unrelated",
  ), true);
});

test("only developer and owner can manage non-developer users in their scope", () => {
  const owner = {
    role: "owner",
    organizationId: "root",
    organizationIds: ["root", "child"],
    deviceIds: [],
  };
  assert.equal(canManageUser(owner, { role: "manager", organizationId: "child" }), true);
  assert.equal(canManageUser(owner, { role: "manager", organizationId: "unrelated" }), false);
  assert.equal(canManageUser(owner, { role: "developer", organizationId: "child" }), false);

  for (const role of ["manager", "dispatcher", "viewer"]) {
    assert.equal(
      canManageUser({ role, deviceIds: [] }, { role: "viewer", organizationId: "root" }),
      false,
    );
    assert.equal(canAssignUserRole(role, "developer"), false);
    assert.equal(canAssignUserRole(role, "manager"), false);
  }

  assert.equal(canManageUser({ role: "developer", deviceIds: [] }, {
    role: "developer",
    organizationId: null,
  }), true);
  assert.equal(canAssignUserRole("developer", "developer"), false);
  assert.equal(canAssignUserRole("developer", "manager"), true);
  assert.equal(canAssignUserRole("owner", "manager"), true);
  assert.equal(canAssignUserRole("owner", "developer"), false);
});

test("account lifecycle actions exclude the actor and Developer targets", () => {
  const developer = { role: "developer", deviceIds: [] };
  const owner = {
    role: "owner",
    organizationId: "root",
    organizationIds: ["root", "child"],
    deviceIds: [],
  };
  const manager = { role: "manager", deviceIds: [] };

  assert.equal(
    canManageAccountLifecycle(developer, "admin", "user", {
      role: "owner",
      organizationId: "root",
    }),
    true,
  );
  assert.equal(
    canManageAccountLifecycle(developer, "admin", "admin", {
      role: "owner",
      organizationId: "root",
    }),
    false,
  );
  assert.equal(
    canManageAccountLifecycle(developer, "admin", "other-admin", {
      role: "developer",
      organizationId: null,
    }),
    false,
  );
  assert.equal(
    canManageAccountLifecycle(owner, "owner-id", "child-user", {
      role: "manager",
      organizationId: "child",
    }),
    true,
  );
  assert.equal(
    canManageAccountLifecycle(owner, "owner-id", "outside-user", {
      role: "manager",
      organizationId: "outside",
    }),
    false,
  );
  assert.equal(
    canManageAccountLifecycle(manager, "manager-id", "user", {
      role: "viewer",
      organizationId: "root",
    }),
    false,
  );
});

test("device filtering preserves objects and assignments", () => {
  const devices = [
    { id: 1, name: "A" },
    { id: 2, name: "B" },
    { id: 3, name: "C" },
  ];

  assert.deepEqual(
    filterAllowedDevices({ role: "dispatcher", deviceIds: [2] }, devices),
    [{ id: 2, name: "B" }],
  );
  assert.deepEqual(
    filterAllowedDevices({ role: "owner", deviceIds: [] }, devices),
    [],
  );
});

test("live messages include only devices assigned to non-administrators", () => {
  const message = {
    devices: [{ id: 1 }, { id: 2 }, { name: "missing id" }],
    positions: [{ deviceId: 1 }, { deviceId: 2 }, {}],
    events: [{ deviceId: 1 }, { deviceId: 2 }, { deviceId: "2" }],
  };

  assert.deepEqual(
    filterLiveMessageForUser({ role: "viewer", deviceIds: [2] }, message),
    {
      devices: [{ id: 2 }],
      positions: [{ deviceId: 2 }],
      events: [{ deviceId: 2 }],
    },
  );
});

test("live messages omit unassigned and malformed device identifiers", () => {
  const message = {
    devices: [{ id: 1 }, { id: Number.NaN }, {}],
    positions: [{ deviceId: 1 }, { deviceId: "1" }, {}],
    events: [{ deviceId: 1 }, { deviceId: Number.MAX_SAFE_INTEGER + 1 }],
  };

  assert.deepEqual(
    filterLiveMessageForUser({ role: "viewer", deviceIds: [1] }, message),
    {
      devices: [{ id: 1 }],
      positions: [{ deviceId: 1 }],
      events: [{ deviceId: 1 }],
    },
  );
});

test("live messages remain complete for developer", () => {
  const message = {
    devices: [{ id: 1 }, { id: 2 }],
    positions: [{ deviceId: 1 }, { deviceId: 2 }],
    events: [{ deviceId: 1 }, { deviceId: 2 }],
  };

  assert.equal(
    filterLiveMessageForUser({ role: "developer", deviceIds: [] }, message),
    message,
  );
});

test("live messages exclude soft-deleted vehicles and preserve module permissions", () => {
  const message = {
    devices: [{ id: 1 }, { id: 2 }],
    positions: [{ deviceId: 1 }, { deviceId: 2 }],
    events: [{ deviceId: 1 }, { deviceId: 2 }],
  };

  assert.deepEqual(
    filterLiveMessageForUser({
      role: "owner",
      deviceIds: [1, 2],
      effectivePermissions: ["map.view", "vehicles.view"],
      excludedDeviceIds: [2],
    }, message),
    {
      devices: [{ id: 1 }],
      positions: [{ deviceId: 1 }],
    },
  );
});

test("effective permissions require role, plan and user adjustments", () => {
  const effective = getEffectivePermissions(
    "viewer",
    ["map", "vehicles", "alerts"],
    { exports: false },
    ["map.view", "vehicles.view", "alerts.view", "vehicles.export"],
    true,
  );
  assert.deepEqual(effective, ["map.view", "vehicles.view", "alerts.view"]);
});

test("engine remote command is disabled by default and requires an explicit grant", () => {
  assert.equal(
    getEffectivePermissions(
      "owner",
      ["vehicles"],
      {},
      [],
      true,
    ).includes("engine.remote_command"),
    false,
  );
  assert.equal(
    getEffectivePermissions(
      "owner",
      ["vehicles"],
      {},
      ["engine.remote_command"],
      true,
    ).includes("engine.remote_command"),
    true,
  );
  assert.equal(
    getEffectivePermissions(
      "developer",
      ["vehicles"],
      {},
      [],
      false,
    ).includes("engine.remote_command"),
    false,
  );
  assert.equal(
    getEffectivePermissions(
      "developer",
      ["vehicles"],
      {},
      ["engine.remote_command"],
      true,
    ).includes("engine.remote_command"),
    true,
  );
});

test("organizations without a plan fail closed while developers remain unrestricted", () => {
  assert.deepEqual(
    getEffectivePermissions("owner", [], {}, [], false, false),
    [],
  );
  assert.deepEqual(
    getEffectivePermissions("developer", [], {}, [], false, false),
    getEffectivePermissions(
      "developer",
      [],
      {},
      [],
      false,
      true,
    ),
  );
});

test("owner-sensitive fields require an explicit adjustment inside the vehicle plan", () => {
  const allowed = getEffectivePermissions(
    "owner",
    ["vehicles"],
    {},
    ["vehicles.view", "sensitive.imei"],
    true,
    true,
  );
  const blocked = getEffectivePermissions(
    "owner",
    ["map"],
    {},
    ["sensitive.imei"],
    true,
    true,
  );
  assert.equal(allowed.includes("sensitive.imei"), true);
  assert.equal(blocked.includes("sensitive.imei"), false);
});

test("live messages omit module data without its effective permission", () => {
  assert.deepEqual(
    filterLiveMessageForUser(
      {
        role: "owner",
        deviceIds: [1],
        effectivePermissions: ["map.view"],
      },
      {
        devices: [{ id: 1 }],
        positions: [{ deviceId: 1 }],
        events: [{ deviceId: 1 }],
      },
    ),
    { positions: [{ deviceId: 1 }] },
  );
});

test("playback requests respect the permission and tightest day limit", () => {
  const now = Date.parse("2026-03-10T12:00:00.000Z");
  assert.equal(
    getPlaybackRangeError(
      { role: "viewer", deviceIds: [], effectivePermissions: [], playbackMaxDays: 0 },
      "2026-03-10T00:00:00.000Z",
      "2026-03-10T12:00:00.000Z",
      now,
    ),
    null,
  );
  assert.match(
    getPlaybackRangeError(
      { role: "viewer", deviceIds: [], effectivePermissions: [], playbackMaxDays: 0 },
      "2026-03-09T21:59:59.000Z",
      "2026-03-10T12:00:00.000Z",
      now,
    ) || "",
    /não incluída/,
  );
  assert.match(
    getPlaybackRangeError(
      {
        role: "manager",
        deviceIds: [],
        effectivePermissions: ["playback.view"],
        playbackMaxDays: 3,
      },
      "2026-03-06T11:59:59.000Z",
      "2026-03-10T12:00:00.000Z",
      now,
    ) || "",
    /no máximo 3 dias/,
  );
  assert.equal(
    getPlaybackRangeError(
      {
        role: "manager",
        deviceIds: [],
        effectivePermissions: ["playback.view"],
        playbackMaxDays: 3,
      },
      "2026-03-07T22:00:00.000Z",
      "2026-03-10T12:00:00.000Z",
      now,
    ),
    null,
  );
  assert.match(
    getPlaybackRangeError(
      {
        role: "manager",
        deviceIds: [],
        effectivePermissions: ["playback.view"],
        playbackMaxDays: 3,
      },
      "2026-03-10T12:00:00.000Z",
      "2026-03-10T12:01:01.000Z",
      now,
    ) || "",
    /não pode terminar no futuro/,
  );
});
