import assert from "node:assert/strict";
import test from "node:test";
import {
  speedLimitKmhToKnots,
  speedLimitKmhUpdateSchema,
  toVehicleSpeedLimitApiResponse,
  toVehicleSpeedLimitMetadata,
  withTraccarSpeedLimit,
} from "../src/speed-limits.js";

test("speed limit schema accepts omission, removal, and supported boundaries", () => {
  assert.equal(speedLimitKmhUpdateSchema.safeParse({}).success, true);
  assert.equal(
    speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh: null }).success,
    true,
  );
  assert.equal(
    speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh: 1 }).success,
    true,
  );
  assert.equal(
    speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh: 300 }).success,
    true,
  );
});

test("speed limit schema rejects negatives, text, decimals, and values outside the range", () => {
  for (const speedLimitKmh of [-1, 0, 301, "120", 45.5]) {
    assert.equal(
      speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh }).success,
      false,
    );
  }
});

test("speed limit is mapped to stored metadata and the API response", () => {
  const savedMetadata = toVehicleSpeedLimitMetadata(120);
  assert.deepEqual(savedMetadata, { speed_limit_kmh: 120 });
  assert.deepEqual(toVehicleSpeedLimitApiResponse(savedMetadata), {
    speedLimitKmh: 120,
  });
  assert.deepEqual(toVehicleSpeedLimitApiResponse({ speed_limit_kmh: null }), {
    speedLimitKmh: null,
  });
});

test("Traccar conversion preserves attributes and removes only speedLimit", () => {
  assert.equal(speedLimitKmhToKnots(100), 100 / 1.852);
  const updated = withTraccarSpeedLimit(
    { id: 21, attributes: { ignition: true, speedLimit: 20 } },
    80,
  );
  assert.equal(updated.attributes.ignition, true);
  assert.equal(updated.attributes.speedLimit, 80 / 1.852);
  assert.deepEqual(withTraccarSpeedLimit(updated, null).attributes, {
    ignition: true,
  });
  assert.throws(() => speedLimitKmhToKnots(0), RangeError);
});
