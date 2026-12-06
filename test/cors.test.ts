import assert from "node:assert/strict";
import { createServer } from "node:http";
import express, { type RequestHandler } from "express";
import test from "node:test";
import { rateLimit } from "express-rate-limit";
import { createCorsMiddleware, parseCorsOrigins } from "../src/cors.js";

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

function createTestApp(limit = 10) {
  const app = express();
  const allowedOrigins = parseCorsOrigins(
    "https://tracker-prod.vercel.app,http://localhost:5173",
    () => {},
  );
  app.use(createCorsMiddleware(allowedOrigins));

  const limiter = rateLimit({
    windowMs: 60_000,
    limit,
    keyGenerator: (request) => request.socket.remoteAddress || "unknown",
    standardHeaders: true,
    legacyHeaders: false,
    skip: (request) => request.method === "OPTIONS",
  });
  const applyRateLimit: RequestHandler = (req, res, next) =>
    limiter(req, res, next);
  app.use(applyRateLimit);
  app.all("/api/private", (_req, res) => res.sendStatus(200));
  return app;
}

test("CORS allows an exact configured origin", async (t) => {
  const baseUrl = await listen(createTestApp(), t);
  const response = await fetch(`${baseUrl}/api/private`, {
    headers: { Origin: "https://tracker-prod.vercel.app" },
  });

  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    "https://tracker-prod.vercel.app",
  );
});

test("CORS rejects unlisted and fake Vercel origins without a server error or CORS headers", async (t) => {
  const baseUrl = await listen(createTestApp(), t);

  for (const origin of [
    "https://other.example.com",
    "https://dominio-falso.vercel.app",
  ]) {
    const response = await fetch(`${baseUrl}/api/private`, {
      headers: { Origin: origin },
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
});

test("requests without Origin continue without CORS headers", async (t) => {
  const baseUrl = await listen(createTestApp(), t);
  const response = await fetch(`${baseUrl}/api/private`);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("preflight permits bearer and JSON headers without rate limiting", async (t) => {
  const baseUrl = await listen(createTestApp(1), t);
  const preflight = await fetch(`${baseUrl}/api/private`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://tracker-prod.vercel.app",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type",
    },
  });

  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "https://tracker-prod.vercel.app",
  );
  assert.deepEqual(
    preflight.headers.get("access-control-allow-headers")
      ?.split(",")
      .map((header) => header.trim().toLowerCase())
      .sort(),
    ["authorization", "content-type"],
  );
  assert.equal(preflight.headers.get("ratelimit-limit"), null);

  const request = await fetch(`${baseUrl}/api/private`, {
    headers: { Origin: "https://tracker-prod.vercel.app" },
  });
  assert.equal(request.status, 200);
});

test("empty or malformed CORS_ORIGINS fails closed and logs a warning", () => {
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);

  assert.deepEqual(parseCorsOrigins(undefined, warn), []);
  assert.deepEqual(
    parseCorsOrigins("https://tracker.example.com,https://*.vercel.app", warn),
    [],
  );
  assert.equal(warnings.length, 2);
});

test("empty or malformed configuration permits only requests without Origin", async (t) => {
  for (const rawOrigins of [
    undefined,
    "https://tracker.example.com,https://*.vercel.app",
  ]) {
    const app = express();
    const allowedOrigins = parseCorsOrigins(rawOrigins, () => {});
    app.use(createCorsMiddleware(allowedOrigins));
    app.get("/api/private", (_req, res) => res.sendStatus(200));
    const baseUrl = await listen(app, t);

    const withOrigin = await fetch(`${baseUrl}/api/private`, {
      headers: { Origin: "https://tracker.example.com" },
    });
    assert.equal(withOrigin.status, 200);
    assert.equal(withOrigin.headers.get("access-control-allow-origin"), null);

    const withoutOrigin = await fetch(`${baseUrl}/api/private`);
    assert.equal(withoutOrigin.status, 200);
    assert.equal(withoutOrigin.headers.get("access-control-allow-origin"), null);
  }
});
