import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import test from "node:test";
import { createApiRateLimiter } from "../src/rate-limit.js";

test("API rate limiter returns 429 after the configured request limit", async (t) => {
  const app = express();
  app.use("/api", createApiRateLimiter(2, 60_000));
  app.get("/api/status", (_request, response) => response.sendStatus(200));

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/status`;

  assert.equal((await fetch(url, { method: "OPTIONS" })).status, 200);
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(url)).status, 200);
  const limitedResponse = await fetch(url);
  assert.equal(limitedResponse.status, 429);
  assert.equal(limitedResponse.headers.get("ratelimit-limit"), "2");
  assert.equal(limitedResponse.headers.get("ratelimit-remaining"), "0");
});
