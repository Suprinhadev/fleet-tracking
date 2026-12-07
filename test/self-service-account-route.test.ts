import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { spawnSync } from "node:child_process";
import path from "node:path";
import express, { type RequestHandler } from "express";
import type { AppUser } from "../src/auth.js";
import { createApiRateLimiters } from "../src/rate-limit.js";
import { createSelfServiceAccountHandlers } from "../src/self-service-account-routes.js";

function makeUser(id: string): AppUser {
  return {
    id,
    role: "manager",
    displayName: "Utilizador A",
    disabled: false,
    organizationId: "11111111-1111-4111-8111-111111111111",
    deviceIds: [10],
    effectivePermissions: ["map.view"],
    playbackMaxDays: 7,
    planCode: "operational",
    planLimits: {},
    sessionRevokedAt: null,
    planAssigned: true,
    accessBlockedReason: null,
  };
}

type AuditEntry = {
  action: string;
  entityType: string;
  entityId: string | number | null;
  userId: string;
  details?: Record<string, unknown>;
};

function makeDependencies(auditEntries: AuditEntry[]) {
  const calls = {
    profileUpdates: [] as Array<Record<string, unknown>>,
    passwordUpdates: [] as Array<Record<string, unknown>>,
    revocations: [] as Array<Record<string, unknown>>,
  };
  const handlers = createSelfServiceAccountHandlers({
    async updateProfile(appUser, authUser, _accessToken, update) {
      calls.profileUpdates.push({ userId: appUser.id, ...update });
      return {
        id: appUser.id,
        displayName: update.displayName ?? appUser.displayName,
        email: authUser.email || null,
        contact: update.contact !== undefined
          ? update.contact
          : String(authUser.user_metadata?.contact || "") || null,
        whatsapp: update.whatsapp !== undefined
          ? update.whatsapp
          : String(authUser.user_metadata?.whatsapp || "") || null,
        emailVerificationRequired: Boolean(update.email),
      };
    },
    async verifyCurrentPassword(_email, currentPassword) {
      return currentPassword === "Password atual válida";
    },
    async updatePassword(userId, newPassword) {
      calls.passwordUpdates.push({ userId, newPassword });
    },
    async revokeSessions(userId, _accessToken, keepCurrent) {
      calls.revocations.push({ userId, keepCurrent });
      return {
        revokedAt: "2026-12-07T10:00:00.000Z",
        keptCurrent: keepCurrent,
      };
    },
    async auditAction(action, entityType, entityId, userId, details) {
      auditEntries.push({ action, entityType, entityId, userId, details });
    },
  });
  return { calls, handlers };
}

function configureApp(
  user: AppUser,
  handlers: ReturnType<typeof createSelfServiceAccountHandlers>,
  middleware: RequestHandler = (_req, _res, next) => next(),
) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.appUser = user;
    res.locals.authUser = {
      id: user.id,
      email: `${user.id}@example.test`,
      user_metadata: {
        contact: "+258 84 000 0000",
        whatsapp: "+258 84 000 0000",
      },
    };
    next();
  });
  app.get("/api/access/me/profile", middleware, handlers.get);
  app.put("/api/access/me/profile", middleware, handlers.update);
  app.post("/api/access/me/password", middleware, handlers.changePassword);
  app.post("/api/access/me/revoke-sessions", middleware, handlers.revoke);
  return app;
}

async function listen(app: express.Express) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const close = () => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  };
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close,
  };
}

function request(
  baseUrl: string,
  path: string,
  method: string,
  body?: unknown,
) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: "Bearer route-test-token",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("startup configuration requires SUPABASE_ANON_KEY", () => {
  const baseEnvironment = {
    ...process.env,
    TRACCAR_API_URL: "https://traccar.example.test",
    TRACCAR_EMAIL: "api@example.test",
    TRACCAR_PASSWORD: "test-password",
    SUPABASE_URL: "https://supabase.example.test",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    CORS_ORIGINS: "https://frontend.example.test",
  };
  const cli = path.resolve("node_modules/tsx/dist/cli.mjs");
  const missing = spawnSync(
    process.execPath,
    [cli, "-e", "import('./src/config.ts')"],
    {
      cwd: process.cwd(),
      env: { ...baseEnvironment, SUPABASE_ANON_KEY: "" },
      encoding: "utf8",
    },
  );
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing environment variable: SUPABASE_ANON_KEY/);

  const configured = spawnSync(
    process.execPath,
    [cli, "-e", "import('./src/config.ts')"],
    {
      cwd: process.cwd(),
      env: { ...baseEnvironment, SUPABASE_ANON_KEY: "public-anon-key" },
      encoding: "utf8",
    },
  );
  assert.equal(configured.status, 0, configured.stderr);
});

test("own profile routes expose and update only allowed fields", async () => {
  const auditEntries: AuditEntry[] = [];
  const { calls, handlers } = makeDependencies(auditEntries);
  const server = await listen(configureApp(makeUser("user-a"), handlers));

  try {
    const profileResponse = await request(
      server.baseUrl,
      "/api/access/me/profile",
      "GET",
    );
    assert.equal(profileResponse.status, 200);
    assert.deepEqual(await profileResponse.json(), {
      id: "user-a",
      displayName: "Utilizador A",
      email: "user-a@example.test",
      contact: "+258 84 000 0000",
      whatsapp: "+258 84 000 0000",
      emailVerificationRequired: false,
    });

    const updateResponse = await request(
      server.baseUrl,
      "/api/access/me/profile",
      "PUT",
      {
        displayName: "Utilizador Atualizado",
        email: "novo@example.test",
        contact: "+258 84 111 1111",
        whatsapp: "+258 84 222 2222",
      },
    );
    assert.equal(updateResponse.status, 200);
    const updated = await updateResponse.json();
    assert.equal(updated.id, "user-a");
    assert.equal(updated.emailVerificationRequired, true);
    assert.equal(calls.profileUpdates.length, 1);
    assert.equal(calls.profileUpdates[0].userId, "user-a");

    const serializedAudit = JSON.stringify(auditEntries);
    assert.match(serializedAudit, /own_profile_updated/);
    assert.doesNotMatch(serializedAudit, /novo@example\.test/);
    assert.doesNotMatch(serializedAudit, /258 84 111/);
  } finally {
    await server.close();
  }
});

test("own profile route rejects target-user and protected role fields", async () => {
  const auditEntries: AuditEntry[] = [];
  const { calls, handlers } = makeDependencies(auditEntries);
  const server = await listen(configureApp(makeUser("user-a"), handlers));

  try {
    const targetResponse = await request(
      server.baseUrl,
      "/api/access/me/profile",
      "PUT",
      { userId: "user-b", displayName: "Outra pessoa" },
    );
    assert.equal(targetResponse.status, 400);
    const roleResponse = await request(
      server.baseUrl,
      "/api/access/me/profile",
      "PUT",
      {
        role: "developer",
        permissions: ["users.manage"],
        organizationId: "22222222-2222-4222-8222-222222222222",
        deviceIds: [20],
        displayName: "Privilégio",
      },
    );
    assert.equal(roleResponse.status, 400);
    assert.equal(calls.profileUpdates.length, 0);
    assert.equal(auditEntries.length, 0);
  } finally {
    await server.close();
  }
});

test("password change requires current password and redacts audit details", async () => {
  const auditEntries: AuditEntry[] = [];
  const { calls, handlers } = makeDependencies(auditEntries);
  const server = await listen(configureApp(makeUser("user-a"), handlers));

  try {
    const invalidResponse = await request(
      server.baseUrl,
      "/api/access/me/password",
      "POST",
      {
        currentPassword: "Password errada",
        newPassword: "Nova password segura 123",
      },
    );
    assert.equal(invalidResponse.status, 401);
    assert.equal(calls.passwordUpdates.length, 0);

    const successResponse = await request(
      server.baseUrl,
      "/api/access/me/password",
      "POST",
      {
        currentPassword: "Password atual válida",
        newPassword: "Nova password segura 123",
      },
    );
    assert.equal(successResponse.status, 204);
    assert.equal(calls.passwordUpdates.length, 1);
    assert.deepEqual(calls.revocations, [{ userId: "user-a", keepCurrent: true }]);

    const serializedAudit = JSON.stringify(auditEntries);
    assert.match(serializedAudit, /own_password_updated/);
    assert.doesNotMatch(serializedAudit, /Password atual|Nova password|newPassword|currentPassword/);
  } finally {
    await server.close();
  }
});

test("session revocation preserves the current session by default", async () => {
  const auditEntries: AuditEntry[] = [];
  const { calls, handlers } = makeDependencies(auditEntries);
  const server = await listen(configureApp(makeUser("user-a"), handlers));

  try {
    const response = await request(
      server.baseUrl,
      "/api/access/me/revoke-sessions",
      "POST",
      {},
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      accessTokensRevokedAt: "2026-12-07T10:00:00.000Z",
      currentSessionKept: true,
    });
    assert.deepEqual(calls.revocations, [{ userId: "user-a", keepCurrent: true }]);
    assert.equal(auditEntries.at(-1)?.action, "own_sessions_revoked");
  } finally {
    await server.close();
  }
});

test("password and session routes return 429 per authenticated user", async () => {
  const auditEntries: AuditEntry[] = [];
  const { handlers } = makeDependencies(auditEntries);
  const user = makeUser("user-a");
  const rateLimiters = createApiRateLimiters({
    windowMs: 60_000,
    accountSecurityLimit: 1,
  });
  const applyLimit: RequestHandler = (req, res, next) =>
    rateLimiters.authenticated(req)(req, res, next);
  const server = await listen(configureApp(user, handlers, applyLimit));

  try {
    const passwordBody = {
      currentPassword: "Password atual válida",
      newPassword: "Nova password segura 123",
    };
    assert.equal(
      (await request(server.baseUrl, "/api/access/me/password", "POST", passwordBody)).status,
      204,
    );
    assert.equal(
      (await request(server.baseUrl, "/api/access/me/password", "POST", passwordBody)).status,
      429,
    );
    assert.equal(
      (await request(server.baseUrl, "/api/access/me/revoke-sessions", "POST", {})).status,
      200,
    );
  } finally {
    await server.close();
  }
});
