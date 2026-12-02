import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedCorsOrigin } from "../src/cors.js";

test("CORS accepts no-origin requests and configured exact origins", () => {
  assert.equal(isAllowedCorsOrigin(undefined, ["https://fleet.example.com"]), true);
  assert.equal(isAllowedCorsOrigin("https://fleet.example.com", ["https://fleet.example.com"]), true);
  assert.equal(isAllowedCorsOrigin("http://localhost:3001", []), true);
});

test("CORS rejects unconfigured Vercel previews and unrelated origins", () => {
  assert.equal(isAllowedCorsOrigin("https://preview-123.vercel.app", []), false);
  assert.equal(isAllowedCorsOrigin("https://attacker.example", ["https://fleet.example.com"]), false);
});
