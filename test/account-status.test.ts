import assert from "node:assert/strict";
import test from "node:test";
import { getAccountStatus, getBlockedUntil } from "../src/account-status.js";

const now = Date.parse("2026-03-01T12:00:00.000Z");

test("block duration supports 365 days and indefinite blocks but rejects longer periods", () => {
  assert.equal(
    getBlockedUntil(365, now),
    "2027-03-01T12:00:00.000Z",
  );
  assert.equal(getBlockedUntil(null, now), null);
  assert.throws(() => getBlockedUntil(366, now), RangeError);
});

test("account status keeps disabled accounts blocked without an expiry", () => {
  assert.equal(getAccountStatus({ disabled: true }, now), "blocked");
  assert.equal(
    getAccountStatus({ disabled: true, blocked_until: null }, now),
    "blocked",
  );
});

test("account status expires temporary blocks at their deadline", () => {
  assert.equal(
    getAccountStatus(
      { disabled: true, blocked_until: "2026-03-01T12:00:01.000Z" },
      now,
    ),
    "blocked",
  );
  assert.equal(
    getAccountStatus(
      { disabled: true, blocked_until: "2026-03-01T12:00:00.000Z" },
      now,
    ),
    "active",
  );
  assert.equal(
    getAccountStatus({ disabled: true, blocked_until: "invalid" }, now),
    "blocked",
  );
});

test("logical deletion takes precedence over blocking and expiry", () => {
  assert.equal(
    getAccountStatus({
      disabled: true,
      blocked_until: "2026-02-01T00:00:00.000Z",
      deleted_at: "2026-02-01T00:00:00.000Z",
    }, now),
    "deleted",
  );
});
