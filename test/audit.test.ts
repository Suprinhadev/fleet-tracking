import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOwnerAuditScope,
  redactAuditDetails,
} from "../src/audit.js";

test("owner audit scope includes the owner subtree and the owner's own historical entries", () => {
  const scope = buildOwnerAuditScope(
    "00000000-0000-4000-8000-000000000001",
    [
      "00000000-0000-4000-8000-000000000010",
      "00000000-0000-4000-8000-000000000011",
    ],
  );

  assert.equal(
    scope,
    "organization_id.in.(00000000-0000-4000-8000-000000000010,00000000-0000-4000-8000-000000000011),user_id.eq.00000000-0000-4000-8000-000000000001",
  );
});

test("owner audit scope remains limited to own entries when no organization is available", () => {
  assert.equal(
    buildOwnerAuditScope(
      "00000000-0000-4000-8000-000000000001",
      [],
    ),
    "user_id.eq.00000000-0000-4000-8000-000000000001",
  );
});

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
