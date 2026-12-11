import assert from "node:assert/strict";
import test from "node:test";
import {
  findVehicleGroupConflicts,
  uniqueVehicleGroupDeviceIds,
} from "../src/vehicle-groups.js";

test("vehicle group memberships deduplicate requested device IDs", () => {
  assert.deepEqual(uniqueVehicleGroupDeviceIds([12, 12, 18]), [12, 18]);
});

test("vehicle group edits reject members from other groups but allow current members", () => {
  const requestedIds = uniqueVehicleGroupDeviceIds([12, 18, 18]);
  const existingMembers = [
    { traccar_device_id: 12, group_id: "current-group" },
    { traccar_device_id: 18, group_id: "another-group" },
    { traccar_device_id: 99, group_id: "another-group" },
  ];

  assert.deepEqual(
    findVehicleGroupConflicts(requestedIds, existingMembers, "current-group"),
    [18],
  );
});

test("vehicle group creation rejects any already assigned requested device", () => {
  assert.deepEqual(
    findVehicleGroupConflicts(
      [12, 18],
      [{ traccar_device_id: 18 }],
    ),
    [18],
  );
});
