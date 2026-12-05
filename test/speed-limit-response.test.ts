import assert from "node:assert/strict";
import test from "node:test";
import { hasConfirmedSpeedLimit } from "../web/lib/speed-limit-response.js";

test("frontend confirms only an exact speed limit in the API response", () => {
  assert.equal(hasConfirmedSpeedLimit({ speedLimitKmh: 120 }, 120), true);
  assert.equal(hasConfirmedSpeedLimit({ speedLimitKmh: null }, null), true);
  assert.equal(hasConfirmedSpeedLimit({ speedLimitKmh: 85 }, 120), false);
  assert.equal(hasConfirmedSpeedLimit({ id: 21 }, 120), false);
  assert.equal(hasConfirmedSpeedLimit(null, 120), false);
  assert.equal(hasConfirmedSpeedLimit([], 120), false);
});
