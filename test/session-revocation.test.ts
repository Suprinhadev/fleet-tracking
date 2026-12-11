import assert from "node:assert/strict";
import test from "node:test";
import { wasTokenRevoked } from "../src/session-revocation.js";

function tokenWithIssuedAt(issuedAt: number) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({
    iat: issuedAt,
    session_id: "123e4567-e89b-42d3-a456-426614174000",
  })}.signature`;
}

test("revocation cutoff invalidates older and same-second access tokens", () => {
  const revokedAt = "2026-11-28T07:00:00.500Z";
  assert.equal(wasTokenRevoked(tokenWithIssuedAt(1795849199), revokedAt), true);
  assert.equal(wasTokenRevoked(tokenWithIssuedAt(1795849200), revokedAt), true);
});

test("access tokens issued after revocation cutoff remain valid", () => {
  assert.equal(
    wasTokenRevoked(
      tokenWithIssuedAt(1795849201),
      "2026-11-28T07:00:00.500Z",
    ),
    false,
  );
});

test("missing cutoff is not revoked but malformed token fails closed when cutoff exists", () => {
  assert.equal(wasTokenRevoked("invalid", null), false);
  assert.equal(wasTokenRevoked("invalid", "2026-11-28T07:00:00.500Z"), true);
});
