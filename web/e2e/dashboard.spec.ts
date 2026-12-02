import { expect, test, type Page, type Route } from "@playwright/test";

const apiOrigin = "http://127.0.0.1:4010";
const supabaseOrigin = "http://127.0.0.1:54321";
const sections = [
  "Visão geral",
  "Mapa",
  "Veículos",
  "Viagens",
  "Alertas",
  "Utilizadores",
  "Geocercas",
  "Auditoria",
  "Definições",
];

const user = {
  id: "00000000-0000-4000-8000-000000000001",
  aud: "authenticated",
  role: "authenticated",
  email: "e2e@example.test",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: {},
  created_at: "2025-01-01T00:00:00.000Z",
};

function createAccessToken() {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({
      sub: user.id,
      role: "authenticated",
      aud: "authenticated",
      email: user.email,
      iat: now,
      exp: now + 3600,
    }),
    "e2e-signature",
  ].join(".");
}

function corsHeaders(origin: string) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  };
}

async function mockBackend(page: Page, rejectLogin = false) {
  await page.route(`${supabaseOrigin}/auth/v1/**`, async (route: Route) => {
    const request = route.request();
    const headers = corsHeaders("http://127.0.0.1:3101");

    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }

    if (new URL(request.url()).pathname === "/auth/v1/token") {
      if (rejectLogin) {
        await route.fulfill({
          status: 400,
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            error: "invalid_grant",
            error_description: "Invalid login credentials",
          }),
        });
        return;
      }

      const accessToken = createAccessToken();
      await route.fulfill({
        status: 200,
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          access_token: accessToken,
          token_type: "bearer",
          expires_in: 3600,
          refresh_token: "e2e-refresh-token",
          user,
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(user),
    });
  });

  await page.route(`${apiOrigin}/**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = corsHeaders("http://127.0.0.1:3101");

    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }

    if (request.method() !== "GET") {
      await route.fulfill({ status: 403, headers, body: "Blocked in E2E mock" });
      return;
    }

    if (url.pathname === "/api/live") {
      await route.fulfill({ status: 204, headers });
      return;
    }

    let payload: unknown = [];
    if (url.pathname === "/api/access/me") {
      payload = {
        role: "developer",
        displayName: "E2E Developer",
        deviceIds: [],
        effectivePermissions: [],
        planCode: null,
        playbackMaxDays: 0,
        accessBlockedReason: null,
      };
    } else if (url.pathname === "/api/notifications/channels") {
      payload = {
        inApp: true,
        browser: false,
        email: false,
        whatsapp: false,
      };
    } else if (url.pathname === "/api/audit") {
      payload = { entries: [], total: 0, totalPages: 0 };
    } else if (url.pathname === "/health") {
      payload = {
        status: "ok",
        checks: { traccar: "not_configured", database: "not_configured" },
      };
    }

    await route.fulfill({
      status: 200,
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  });

  await page.route("**tile.openstreetmap.org/**", async (route) => {
    await route.fulfill({ status: 204 });
  });
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Email").fill(user.email);
  await page.locator("#login-password").fill("local-e2e-password");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(
    page.locator(".main-area").getByRole("heading", {
      level: 1,
      name: "Visão geral",
    }),
  ).toBeVisible();
}

async function visitSection(page: Page, section: string) {
  const menuButton = page.getByRole("button", { name: "Abrir menu" });
  if (await menuButton.isVisible()) await menuButton.click();

  await page
    .locator("#fleet-sidebar")
    .getByRole("button", { name: section, exact: true })
    .click();
  await expect(
    page.locator(".main-area").getByRole("heading", { level: 1, name: section }),
  ).toBeVisible();
}

test("login error keeps the form available", async ({ page }) => {
  await mockBackend(page, true);
  await page.goto("/");
  await page.getByLabel("Email").fill(user.email);
  await page.locator("#login-password").fill("wrong-local-password");
  await page.getByRole("button", { name: "Entrar" }).click();

  await expect(page.locator(".form-error[role='alert']"))
    .toHaveText("Email ou senha inválida.");
  await expect(page.getByLabel("Email")).toBeEnabled();
});

test("user creation is blocked when no active organization is available", async ({ page }) => {
  await mockBackend(page);
  await signIn(page);
  await visitSection(page, "Utilizadores");
  await page.getByRole("button", { name: "Novo utilizador", exact: true }).first().click();

  await expect(page.getByText(
    "Não há organizações activas disponíveis. Crie ou restaure uma antes de criar utilizadores.",
    { exact: true },
  )).toBeVisible();
  await expect(page.getByRole("button", { name: "Criar utilizador" })).toBeDisabled();
});

test("desktop can navigate every non-destructive dashboard section", async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);

  for (const section of sections) {
    await visitSection(page, section);
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(1280);
  }
});

test("mobile login and navigation work at 375px without horizontal overflow", async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");

  const fontSize = await page.getByLabel("Email").evaluate((input) =>
    Number.parseFloat(getComputedStyle(input).fontSize),
  );
  expect(fontSize).toBeGreaterThanOrEqual(16);

  await page.getByLabel("Email").fill(user.email);
  await page.locator("#login-password").fill("local-e2e-password");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(
    page.locator(".main-area").getByRole("heading", {
      level: 1,
      name: "Visão geral",
    }),
  ).toBeVisible();

  for (const section of sections) {
    await visitSection(page, section);
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);
  }
});
