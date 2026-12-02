import assert from "node:assert/strict";
import test from "node:test";
import { redactAuditDetails } from "../src/audit.js";

test("redacts sensitive values recursively in audit details", () => {
  assert.deepEqual(
    redactAuditDetails({
      action: "vehicle_updated",
      changedFields: ["imei", "simPhone"],
      email: "private@example.test",
      password: "never-store-this",
      nested: [{ chassis: "secret-chassis", simPhone: "+258000000000" }],
      photoUrl: "https://example.test/private-image",
      deviceIds: [1, 2],
    }),
    {
      action: "vehicle_updated",
      changedFields: ["imei", "simPhone"],
      email: "[redigido]",
      password: "[redigido]",
      nested: [{ chassis: "[redigido]", simPhone: "[redigido]" }],
      photoUrl: "[redigido]",
      deviceIds: [1, 2],
    },
  );
});
