import assert from "node:assert/strict";
import test from "node:test";
import {
  assignGeofenceToDevices,
  canAccessGeofenceDevices,
  getGeofencesForUser,
} from "../src/geofences.js";

test("assigns a geofence once per distinct device", async () => {
  const permissions: Array<{ deviceId: number; geofenceId: number }> = [];
  await assignGeofenceToDevices(
    [2, 2, 7],
    34,
    async (permission) => {
      permissions.push(permission);
    },
  );

  assert.deepEqual(permissions, [
    { deviceId: 2, geofenceId: 34 },
    { deviceId: 7, geofenceId: 34 },
  ]);
});

test("non-developers can access only geofence devices in their resolved scope", () => {
  assert.equal(canAccessGeofenceDevices("owner", [2, 7], [2, 7]), true);
  assert.equal(canAccessGeofenceDevices("owner", [2, 8], [2, 7]), false);
  assert.equal(canAccessGeofenceDevices("manager", [2], undefined), false);
  assert.equal(canAccessGeofenceDevices("developer", [8], undefined), true);
  assert.equal(canAccessGeofenceDevices("developer", [0], undefined), false);
});

test("non-developers query only scoped devices and deduplicate geofences", async () => {
  const requestedDeviceIds: number[] = [];
  const result = await getGeofencesForUser(
    "manager",
    [2, 2, 0, -1, 7],
    async (query) => {
      assert.ok(query);
      requestedDeviceIds.push(query.deviceId);
      return [{ id: 5, name: "Shared" }];
    },
  );

  assert.deepEqual(requestedDeviceIds, [2, 7]);
  assert.deepEqual(result, [{ id: 5, name: "Shared" }]);
});

test("owner and manager with no visible devices receive no geofences", async () => {
  for (const role of ["owner", "manager"]) {
    let requests = 0;
    const result = await getGeofencesForUser(role, [], async () => {
      requests++;
      return [{ id: 55 }];
    });

    assert.deepEqual(result, []);
    assert.equal(requests, 0);
  }
});

test("developer receives all geofences without device filtering", async () => {
  let unfilteredRequest = false;
  const result = await getGeofencesForUser(
    "developer",
    [],
    async (query) => {
      unfilteredRequest = query === undefined;
      return [{ id: 1 }, { id: 2 }];
    },
  );

  assert.equal(unfilteredRequest, true);
  assert.deepEqual(result, [{ id: 1 }, { id: 2 }]);
});
