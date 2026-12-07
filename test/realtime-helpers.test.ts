import assert from "node:assert/strict";
import test from "node:test";
import { mergeDeviceUpdates } from "../web/lib/device-updates.js";
import { interpolateMarker } from "../web/lib/marker-interpolation.js";

test("partial device updates preserve metadata while applying explicit values", () => {
  const current = [{ id: 1, name: "Viatura", plate: "ABC", category: "car", speedLimitKmh: 90, status: "offline" }];
  const updates = [{ id: 1, name: "Viatura", plate: undefined, category: undefined, speedLimitKmh: null, status: "online" }];
  assert.deepEqual(mergeDeviceUpdates(current, updates), [{
    id: 1, name: "Viatura", plate: "ABC", category: "car", speedLimitKmh: null, status: "online",
  }]);
});

test("marker interpolation clamps coordinates and follows the shortest angular arc", () => {
  const from = { latitude: -25, longitude: 32, course: 350 };
  const to = { latitude: -24, longitude: 34, course: 10 };
  assert.deepEqual(interpolateMarker(from, to, -1), from);
  assert.deepEqual(interpolateMarker(from, to, 0.5), { latitude: -24.5, longitude: 33, course: 0 });
  assert.deepEqual(interpolateMarker(from, to, 2), to);
  assert.equal(interpolateMarker(to, from, 0.5).course, 0);
});
