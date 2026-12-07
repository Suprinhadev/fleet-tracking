import assert from "node:assert/strict";
import { createServer } from "node:http";
import express, { type RequestHandler } from "express";
import test from "node:test";
import {
  createApiRateLimiters,
  getTrustProxySetting,
} from "../src/rate-limit.js";

async function listen(
  app: express.Express,
  t: test.TestContext,
): Promise<string> {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

test("unauthenticated requests are limited by forwarded client IP, not the Caddy IP", async (t) => {
  assert.equal(getTrustProxySetting("1"), 1);
  assert.equal(getTrustProxySetting(undefined), false);
  assert.equal(getTrustProxySetting("true"), false);

  const app = express();
  app.set("trust proxy", getTrustProxySetting("1"));
  const limiters = createApiRateLimiters({
    windowMs: 60_000,
    unauthenticatedLimit: 1,
  });
  const rejectAsUnauthenticated: RequestHandler = (req, res) =>
    limiters.unauthenticated(req, res, () => {
      res.status(401).json({ error: "Missing bearer token" });
    });

  app.get("/api/private", rejectAsUnauthenticated);
  app.options("/api/private", limiters.unauthenticated, (_req, res) => {
    res.sendStatus(204);
  });
  const baseUrl = await listen(app, t);

  const fetchWithIp = (ip: string, method = "GET") =>
    fetch(`${baseUrl}/api/private`, {
      method,
      headers: { "x-forwarded-for": ip },
    });

  assert.equal((await fetchWithIp("203.0.113.10")).status, 401);
  const blocked = await fetchWithIp("203.0.113.10");
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), {
    error: "Demasiados pedidos. Tente novamente mais tarde.",
  });
  assert.equal((await fetchWithIp("203.0.113.11")).status, 401);
  assert.equal((await fetchWithIp("203.0.113.10", "OPTIONS")).status, 204);
  assert.equal((await fetchWithIp("203.0.113.10", "OPTIONS")).status, 204);
});

test("authenticated limits are per user and per route, with stricter tiers for costly routes", async (t) => {
  const app = express();
  app.set("trust proxy", getTrustProxySetting("1"));
  const limiters = createApiRateLimiters({
    windowMs: 60_000,
    standardLimit: 1,
    expensiveReadLimit: 1,
    writeLimit: 1,
  });
  const setTestUser: RequestHandler = (req, res, next) => {
    res.locals.appUser = { id: req.header("x-test-user") || "missing-user" };
    next();
  };
  const applyAuthenticatedLimit: RequestHandler = (req, res, next) =>
    limiters.authenticated(req)(req, res, next);
  const respond: RequestHandler = (_req, res) => {
    res.sendStatus(200);
  };

  app.get("/api/devices", setTestUser, applyAuthenticatedLimit, respond);
  app.get("/api/reports/summary", setTestUser, applyAuthenticatedLimit, respond);
  app.post("/api/devices", setTestUser, applyAuthenticatedLimit, respond);
  const baseUrl = await listen(app, t);
  const send = (
    path: string,
    user: string,
    method = "GET",
    ip = "203.0.113.20",
  ) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-test-user": user,
        "x-forwarded-for": ip,
      },
    });

  assert.equal((await send("/api/devices", "user-a")).status, 200);
  assert.equal((await send("/api/devices", "user-b")).status, 200);
  assert.equal((await send("/api/devices", "user-a", "GET", "203.0.113.21")).status, 429);
  assert.equal((await send("/api/reports/summary", "user-a")).status, 200);
  assert.equal((await send("/api/devices", "user-a", "POST")).status, 200);
  assert.equal((await send("/api/devices", "user-a", "POST")).status, 429);
});

test("account security routes use a stricter per-user limit", async (t) => {
  const app = express();
  app.use(express.json());
  const limiters = createApiRateLimiters({
    windowMs: 60_000,
    accountSecurityLimit: 1,
  });
  const setTestUser: RequestHandler = (_req, res, next) => {
    res.locals.appUser = { id: "account-user" };
    next();
  };
  const applyAuthenticatedLimit: RequestHandler = (req, res, next) =>
    limiters.authenticated(req)(req, res, next);
  app.post(
    "/api/access/me/password",
    setTestUser,
    applyAuthenticatedLimit,
    (_req, res) => res.sendStatus(204),
  );
  const baseUrl = await listen(app, t);

  assert.equal((await fetch(`${baseUrl}/api/access/me/password`, { method: "POST" })).status, 204);
  assert.equal((await fetch(`${baseUrl}/api/access/me/password`, { method: "POST" })).status, 429);
});

test("report fan-out limit is configurable and invalid environment values fail clearly", async (t) => {
  const previousTripsLimit = process.env.RATE_LIMIT_TRIPS_PER_MINUTE;
  const previousWriteLimit = process.env.RATE_LIMIT_WRITE_PER_MINUTE;
  process.env.RATE_LIMIT_TRIPS_PER_MINUTE = "2";
  delete process.env.RATE_LIMIT_WRITE_PER_MINUTE;

  try {
    const app = express();
    const limiters = createApiRateLimiters({
      windowMs: 60_000,
      standardLimit: 10,
      expensiveReadLimit: 1,
      writeLimit: 5,
    });
    const setTestUser: RequestHandler = (_req, res, next) => {
      res.locals.appUser = { id: "report-user" };
      next();
    };
    const applyAuthenticatedLimit: RequestHandler = (req, res, next) =>
      limiters.authenticated(req)(req, res, next);
    app.get("/api/reports/trips", setTestUser, applyAuthenticatedLimit, (_req, res) => {
      res.sendStatus(200);
    });
    app.get("/api/reports/summary", setTestUser, applyAuthenticatedLimit, (_req, res) => {
      res.sendStatus(200);
    });
    const baseUrl = await listen(app, t);

    assert.equal((await fetch(`${baseUrl}/api/reports/trips`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/reports/trips`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/reports/trips`)).status, 429);
    assert.equal((await fetch(`${baseUrl}/api/reports/summary`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/reports/summary`)).status, 429);

    process.env.RATE_LIMIT_WRITE_PER_MINUTE = "0";
    assert.throws(
      () => createApiRateLimiters(),
      /RATE_LIMIT_WRITE_PER_MINUTE must be a positive integer/,
    );
  } finally {
    if (previousTripsLimit === undefined) {
      delete process.env.RATE_LIMIT_TRIPS_PER_MINUTE;
    } else {
      process.env.RATE_LIMIT_TRIPS_PER_MINUTE = previousTripsLimit;
    }
    if (previousWriteLimit === undefined) {
      delete process.env.RATE_LIMIT_WRITE_PER_MINUTE;
    } else {
      process.env.RATE_LIMIT_WRITE_PER_MINUTE = previousWriteLimit;
    }
  }
});
