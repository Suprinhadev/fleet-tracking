import assert from "node:assert/strict";
import test from "node:test";
import { getChangedProfileEmail } from "../web/lib/profile-email.js";

test("profile save does not request email verification when the address is unchanged", () => {
  assert.equal(getChangedProfileEmail("person@example.test", " Person@Example.Test "), undefined);
  assert.equal(getChangedProfileEmail("person@example.test", ""), undefined);
});

test("profile save returns a trimmed email only when the address changes", () => {
  assert.equal(
    getChangedProfileEmail("person@example.test", " next@example.test "),
    "next@example.test",
  );
});
