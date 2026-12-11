import assert from "node:assert/strict";
import test from "node:test";
import {
  parseGeofenceArea,
  polygonAreaWkt,
} from "../web/lib/geofences.js";
import {
  assignGeofenceToDevices,
  getGeofencesForUser,
} from "../src/geofences.js";

test("assigns a geofence to each device with the individual Traccar permission payload", async () => {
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

test("closes a polygon and emits Traccar-compatible WKT", () => {
  const area = polygonAreaWkt([
    [-25.86, 32.54],
    [-25.87, 32.55],
    [-25.88, 32.54],
  ]);

  assert.equal(
    area,
    "POLYGON ((-25.860000 32.540000, -25.870000 32.550000, -25.880000 32.540000, -25.860000 32.540000))",
  );
  assert.deepEqual(parseGeofenceArea(area), {
    type: "polygon",
    points: [
      [-25.86, 32.54],
      [-25.87, 32.55],
      [-25.88, 32.54],
      [-25.86, 32.54],
    ],
  });
});

test("parses existing circle geofences and rejects incomplete polygons", () => {
  assert.deepEqual(parseGeofenceArea("CIRCLE (-25.86,32.54,500)"), {
    type: "circle",
    center: [-25.86, 32.54],
    radius: 500,
  });
  assert.equal(parseGeofenceArea("POLYGON ((-25 32, -26 33))"), null);
});

test("non-developers query only geofences associated with their allowed devices", async () => {
  const requestedDeviceIds: number[] = [];
  const result = await getGeofencesForUser(
    "manager",
    [2, 2, 0, -1, 7],
    async (query) => {
      assert.ok(query);
      requestedDeviceIds.push(query.deviceId);
      return [{ id: query.deviceId, name: `Fence ${query.deviceId}` }];
    },
  );

  assert.deepEqual(requestedDeviceIds, [2, 7]);
  assert.deepEqual(result.map((geofence) => geofence.id), [2, 7]);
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

test("geofence results are deduplicated across assigned devices", async () => {
  const result = await getGeofencesForUser(
    "viewer",
    [1, 2],
    async () => [{ id: 5, name: "Shared" }],
  );

  assert.deepEqual(result, [{ id: 5, name: "Shared" }]);
});
