import assert from "node:assert/strict";
import test from "node:test";
import {
  speedLimitKmhToKnots,
  speedLimitKmhUpdateSchema,
  toVehicleSpeedLimitApiResponse,
  toVehicleSpeedLimitMetadata,
  withTraccarSpeedLimit,
} from "../src/speed-limits.js";

test("vehicle speed limit API accepts an omitted field or null removal", () => {
  assert.equal(speedLimitKmhUpdateSchema.safeParse({}).success, true);
  assert.equal(
    speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh: null }).success,
    true,
  );
  assert.equal(
    speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh: 300 }).success,
    true,
  );
  assert.equal(
    speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh: 1 }).success,
    true,
  );
});

test("vehicle speed limit API rejects negative, text, and out-of-range values", () => {
  for (const speedLimitKmh of [-1, 0, 301, "120", 45.5]) {
    assert.equal(
      speedLimitKmhUpdateSchema.safeParse({ speedLimitKmh }).success,
      false,
    );
  }
});

test("vehicle API maps saved limits to the database and returned field", () => {
  const savedMetadata = toVehicleSpeedLimitMetadata(120);
  assert.deepEqual(savedMetadata, { speed_limit_kmh: 120 });
  assert.deepEqual(toVehicleSpeedLimitApiResponse(savedMetadata), {
    speedLimitKmh: 120,
  });
  assert.deepEqual(toVehicleSpeedLimitApiResponse({ speed_limit_kmh: null }), {
    speedLimitKmh: null,
  });
});

test("vehicle API maps the camel-case limit to the Supabase column", () => {
  assert.deepEqual(toVehicleSpeedLimitMetadata(120), { speed_limit_kmh: 120 });
  assert.deepEqual(toVehicleSpeedLimitMetadata(null), { speed_limit_kmh: null });
});

test("Traccar speed limit conversion preserves other attributes and supports removal", () => {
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
