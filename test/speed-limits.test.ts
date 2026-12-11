import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveSpeedLimitKmh,
  speedLimitKmhSchema,
  speedLimitKmhToKnots,
  withTraccarSpeedLimit,
} from "../src/speed-limits.js";

test("vehicle speed limit overrides the group and falls back when absent", () => {
  assert.equal(resolveSpeedLimitKmh(90, 60), 90);
  assert.equal(resolveSpeedLimitKmh(null, 60), 60);
  assert.equal(resolveSpeedLimitKmh(undefined, null), null);
});

test("converts validated kilometers per hour to Traccar knots", () => {
  assert.equal(speedLimitKmhSchema.safeParse(1).success, true);
  assert.equal(speedLimitKmhSchema.safeParse(300).success, true);
  assert.equal(speedLimitKmhSchema.safeParse(null).success, true);
  assert.equal(speedLimitKmhSchema.safeParse(0).success, false);
  assert.equal(speedLimitKmhSchema.safeParse(301).success, false);
  assert.equal(speedLimitKmhSchema.safeParse(45.5).success, false);
  assert.equal(speedLimitKmhToKnots(100), 100 / 1.852);
  assert.throws(() => speedLimitKmhToKnots(0), RangeError);
  assert.throws(() => speedLimitKmhToKnots(301), RangeError);
  assert.throws(() => speedLimitKmhToKnots(45.5), RangeError);
});

test("updates only the Traccar speedLimit attribute and removes an unset override", () => {
  const device = {
    id: 21,
    attributes: { ignition: true, speedLimit: 20 },
  };
  const updated = withTraccarSpeedLimit(device, 80);

  assert.equal(updated.attributes.ignition, true);
  assert.equal(updated.attributes.speedLimit, 80 / 1.852);
  assert.equal(device.attributes.speedLimit, 20);
  assert.deepEqual(
    withTraccarSpeedLimit(updated, null).attributes,
    { ignition: true },
  );
});
