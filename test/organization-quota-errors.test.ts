import assert from "node:assert/strict";
import test from "node:test";
import { getOrganizationQuotaErrorMessage } from "../src/organization-quota-errors.js";

test("extracts the user-facing message from a database quota rejection", () => {
  assert.equal(
    getOrganizationQuotaErrorMessage({
      message: "organization_quota:Limite de vehicles atingido pelo plano operacional",
    }),
    "Limite de vehicles atingido pelo plano operacional",
  );
});

test("does not classify unrelated or malformed database errors as quota rejections", () => {
  assert.equal(getOrganizationQuotaErrorMessage(new Error("Database unavailable")), null);
  assert.equal(getOrganizationQuotaErrorMessage({ message: 42 }), null);
  assert.equal(getOrganizationQuotaErrorMessage(null), null);
});
