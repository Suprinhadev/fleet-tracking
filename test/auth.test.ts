import assert from "node:assert/strict";
import test from "node:test";
import { isProvisionedAppProfile } from "../src/provisioning.js";

test("rejects absent, disabled-role-invalid and malformed application profiles", () => {
  assert.equal(isProvisionedAppProfile(null), false);
  assert.equal(isProvisionedAppProfile({}), false);
  assert.equal(isProvisionedAppProfile({
    role: "administrator",
    disabled: false,
  }), false);
});

test("accepts only provisioned roles with a disabled flag", () => {
  assert.equal(isProvisionedAppProfile({
    role: "viewer",
    disabled: false,
  }), true);
  assert.equal(isProvisionedAppProfile({
    role: "developer",
    disabled: true,
  }), true);
});
