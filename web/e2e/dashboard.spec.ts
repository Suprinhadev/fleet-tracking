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

async function mockBackend(
  page: Page,
  rejectLogin = false,
  includeTripFixtures = false,
  accessRole = "developer",
  includeMapPositionFixtures = false,
  effectivePermissions?: string[],
  includeSpeedRuleFixtures = false,
  omitSavedSpeedLimit = false,
  rateLimitLive = false,
) {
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

    if (
      request.method() === "PUT" &&
      /\/api\/access\/users\/[^/]+\/permissions$/.test(url.pathname)
    ) {
      const requestBody = JSON.parse(request.postData() || "{}") as {
        preset?: string | null;
        permissions?: string[];
        sensitivePermissions?: string[];
        playbackMaxDays?: number;
      };
      await route.fulfill({
        status: 200,
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          preset: requestBody.preset || null,
          permissions: requestBody.permissions || [],
          sensitive_permissions: requestBody.sensitivePermissions || [],
          playback_max_days: requestBody.playbackMaxDays || 0,
        }),
      });
      return;
    }

    if (
      includeSpeedRuleFixtures &&
      request.method() === "PUT" &&
      url.pathname === "/api/devices/22"
    ) {
      await route.fulfill({
        status: 200,
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(omitSavedSpeedLimit
          ? { id: 22 }
          : { id: 22, ...JSON.parse(request.postData() || "{}") }),
      });
      return;
    }

    if (request.method() !== "GET") {
      await route.fulfill({ status: 403, headers, body: "Blocked in E2E mock" });
      return;
    }

    if (url.pathname === "/api/live") {
      if (rateLimitLive) {
        await route.fulfill({
          status: 429,
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            error: "Demasiados pedidos. Tente novamente mais tarde.",
          }),
        });
        return;
      }
      await route.fulfill({ status: 204, headers });
      return;
    }

    let payload: unknown = [];
    if (url.pathname === "/api/access/me") {
      payload = {
        role: accessRole,
        displayName: accessRole === "developer" ? "E2E Developer" : "E2E Gestor",
        deviceIds: includeTripFixtures ? [21, 22] : [],
        effectivePermissions: effectivePermissions || (includeTripFixtures
          ? [
              "trips.view",
              "playback.view",
              "trips.export",
              "reports.export",
              "users.manage",
            ]
          : accessRole === "manager"
            ? ["map.view", "vehicles.view", "alerts.view", "trips.view"]
            : []),
        planCode: null,
        playbackMaxDays: includeTripFixtures ? 30 : 0,
        accessBlockedReason: null,
      };
    } else if (url.pathname === "/api/devices" && includeTripFixtures) {
      payload = [
        {
          id: 21,
          name: "Viatura Norte",
          uniqueId: "e2e-vehicle-21",
          status: "offline",
          plate: "AB-123-CD",
          ...(includeSpeedRuleFixtures ? { speedLimitKmh: 85 } : {}),
        },
        {
          id: 22,
          name: "Viatura Sul",
          uniqueId: "e2e-vehicle-22",
          status: "offline",
          plate: "EF-456-GH",
        },
      ];
    } else if (url.pathname === "/api/positions" && includeMapPositionFixtures) {
      const fixTime = new Date(Date.now() - 60_000).toISOString();
      payload = [
        {
          id: 1,
          deviceId: 21,
          fixTime,
          speed: 0,
          latitude: -25.86,
          longitude: 32.55,
          course: 0,
          attributes: { ignition: false },
        },
        {
          id: 2,
          deviceId: 22,
          fixTime,
          speed: 0,
          latitude: -25.87,
          longitude: 32.56,
          course: 0,
          attributes: { ignition: true },
        },
      ];
    } else if (url.pathname === "/api/positions") {
      payload = [];
    } else if (url.pathname === "/api/alerts") {
      payload = [
        {
          event_id: 1001,
          device_id: 21,
          type: "overspeed",
          event_time: "2026-03-03T10:00:00.000Z",
          status: "open",
        },
        {
          event_id: 1002,
          device_id: 21,
          type: "geofenceEnter",
          event_time: "2026-03-03T10:05:00.000Z",
          status: "open",
        },
      ];
    } else if (url.pathname === "/api/access/users" && includeTripFixtures) {
      payload = [
        {
          id: "00000000-0000-4000-8000-000000000021",
          email: "norte@example.test",
          contact: "+258 84 000 0021",
          displayName: "Utilizador Norte",
          role: "viewer",
          disabled: false,
          createdAt: "2025-01-01T00:00:00.000Z",
          deviceIds: [21],
        },
        {
          id: "00000000-0000-4000-8000-000000000022",
          email: "sul@example.test",
          contact: null,
          displayName: "Utilizador Sul",
          role: "viewer",
          disabled: false,
          createdAt: "2025-01-01T00:00:00.000Z",
          deviceIds: [22],
        },
      ];
    } else if (url.pathname === "/api/reports/trips" && includeTripFixtures) {
      const deviceId = Number(url.searchParams.get("deviceId"));
      payload = [{
        deviceId,
        startTime: deviceId === 21
          ? "2026-03-01T10:00:00.000Z"
          : "2026-03-02T10:00:00.000Z",
        endTime: deviceId === 21
          ? "2026-03-01T11:00:00.000Z"
          : "2026-03-02T11:00:00.000Z",
        distance: 18_520,
        duration: 3_600_000,
        averageSpeed: 10,
        maxSpeed: 20,
      }];
    } else if (url.pathname === "/api/reports/route" && includeTripFixtures) {
      const start = Date.parse("2026-03-01T10:00:00.000Z");
      payload = Array.from({ length: 60 }, (_, index) => ({
        latitude: -25.9 + index * 0.0001,
        longitude: 32.6 + index * 0.0001,
        fixTime: new Date(start + index * 60_000).toISOString(),
        speed: 1,
        course: 90,
      }));
    } else if (url.pathname === "/api/reports/stops" && includeTripFixtures) {
      payload = [];
    } else if (url.pathname === "/api/notifications/channels") {
      payload = {
        inApp: true,
        browser: false,
        email: false,
        whatsapp: false,
      };
    } else if (url.pathname === "/api/audit") {
      const userId = url.searchParams.get("userId");
      payload = userId
        ? {
            entries: [{
              id: 101,
              action: "user_updated",
              entity_type: "user",
              entity_id: userId,
              user_id: userId,
              actor_display_name: "Utilizador Norte",
              details: {},
              created_at: new Date().toISOString(),
            }],
            page: 1,
            pageSize: 5,
            total: 1,
            totalPages: 1,
          }
        : { entries: [], page: 1, pageSize: 50, total: 0, totalPages: 0 };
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

test("live feed does not retry in a loop after HTTP 429", async ({ page }) => {
  let liveRequestCount = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === apiOrigin && url.pathname === "/api/live" && request.method() === "GET") {
      liveRequestCount += 1;
    }
  });
  await mockBackend(page, false, false, "developer", false, undefined, false, false, true);
  await signIn(page);
  await page.waitForTimeout(3500);

  expect(liveRequestCount).toBe(1);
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

test("user creation separates details and permissions and limits roles and presets", async ({ page }) => {
  await mockBackend(page);
  await signIn(page);
  await visitSection(page, "Utilizadores");
  await page.getByRole("button", { name: "Novo utilizador", exact: true }).first().click();

  const roleSelect = page.locator(".user-create-form select[name='role']");
  await expect(roleSelect.locator("option")).toHaveCount(2);
  await expect(roleSelect.locator("option[value='owner']")).toHaveText("Dono");
  await expect(roleSelect.locator("option[value='manager']")).toHaveText("Gestor");
  await expect(roleSelect).toHaveValue("manager");

  await page.getByRole("tab", { name: "Permissões" }).click();
  const presetSelect = page.locator(".user-create-form select[name='preset']");
  await expect(presetSelect).toHaveValue("operacional");
  await expect(presetSelect.locator("option[value='completo']")).toHaveCount(0);

  await page.getByRole("tab", { name: "Utilizador", exact: true }).click();
  await roleSelect.selectOption("owner");
  await page.getByRole("tab", { name: "Permissões" }).click();
  await expect(presetSelect).toHaveValue("completo");
  await expect(presetSelect.locator("option[value='completo']")).toHaveCount(1);
});

test("manager cannot access user creation even if users.manage is assigned", async ({ page }) => {
  await mockBackend(page, false, false, "manager", false, ["users.manage"]);
  await signIn(page);
  await expect(
    page.locator("#fleet-sidebar").getByRole("button", { name: "Utilizadores" }),
  ).not.toBeVisible();
});

test("desktop can navigate every non-destructive dashboard section", async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);

  for (const section of sections) {
    await visitSection(page, section);
    const overflow = await page.evaluate(() => {
      const width = window.innerWidth;
      return [...document.querySelectorAll<HTMLElement>("body *")]
        .map((element) => ({
          tag: element.tagName,
          className: element.className,
          text: element.textContent?.trim().slice(0, 60),
          right: element.getBoundingClientRect().right,
        }))
        .filter((item) => item.right > width + 1)
        .sort((left, right) => right.right - left.right)
        .slice(0, 5);
    });
    if (overflow.length) {
      throw new Error(`overflow-check:${section}:${JSON.stringify(overflow)}`);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(1280);
  }
});

test("trips aggregate visible vehicles, filter by vehicle and user, and restore the period", async ({ page }) => {
  await mockBackend(page, false, true);
  await signIn(page);
  await visitSection(page, "Viagens");

  const search = page.getByLabel("Pesquisar viagens por veículo ou matrícula");
  const userFilter = page.getByLabel("Filtrar viagens por utilizador");
  const tripItems = page.locator(".trip-list .trip-item");
  expect(await page.locator(".trips-filters").evaluate((element) =>
    getComputedStyle(element).width,
  )).toBe("300px");
  expect(await search.evaluate((element) =>
    getComputedStyle(element).height,
  )).toBe("34px");
  await expect(tripItems.filter({ hasText: "Viatura Norte" })).toHaveCount(1);
  await expect(tripItems.filter({ hasText: "Viatura Sul" })).toHaveCount(1);

  await tripItems.filter({ hasText: "Viatura Norte" }).click();
  await page.getByLabel("Velocidade da reprodução").selectOption("0.5");
  await page.getByRole("button", { name: "Reproduzir trajeto" }).click();
  await expect(page.getByRole("button", { name: "Pausar reprodução" })).toBeVisible();
  const map = page.locator(".trip-map-panel .leaflet-container");
  const mapBounds = await map.boundingBox();
  expect(mapBounds).not.toBeNull();
  if (!mapBounds) throw new Error("Trip map is not measurable.");
  const mapX = mapBounds.x + mapBounds.width / 2;
  const mapY = mapBounds.y + mapBounds.height / 2;
  await page.mouse.move(mapX, mapY);
  await page.mouse.down();
  await page.mouse.move(mapX + 60, mapY + 30, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".selected-trip-details")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pausar reprodução" })).toBeVisible();

  await search.fill("AB-123");
  await expect(tripItems.filter({ hasText: "Viatura Norte" })).toHaveCount(1);
  await expect(tripItems.filter({ hasText: "Viatura Sul" })).toHaveCount(0);

  await search.clear();
  await expect(
    userFilter.locator('option[value="00000000-0000-4000-8000-000000000022"]'),
  ).toBeAttached();
  await userFilter.selectOption("00000000-0000-4000-8000-000000000022");
  await expect(tripItems.filter({ hasText: "Viatura Sul" })).toHaveCount(1);
  await expect(tripItems.filter({ hasText: "Viatura Norte" })).toHaveCount(0);

  await page.getByRole("button", { name: "7 dias", exact: true }).click();
  await page.reload();
  await expect(
    page.locator(".main-area").getByRole("heading", {
      level: 1,
      name: "Visão geral",
    }),
  ).toBeVisible();
  await visitSection(page, "Viagens");
  await expect(page.locator(".period-tabs button.active")).toHaveText("7 dias");
  await expect(tripItems.filter({ hasText: "Viatura Norte" })).toHaveCount(1);
  await expect(tripItems.filter({ hasText: "Viatura Sul" })).toHaveCount(1);
  await expect(userFilter).toHaveValue("all");

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(search).toBeVisible();
  expect(await search.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).fontSize),
  )).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);
});

test("mini-link offline opens the vehicle state filter at 375px", async ({ page }) => {
  await mockBackend(page, false, true);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await page.goto("/?filtro=offline");

  await expect(
    page.locator(".main-area").getByRole("heading", { level: 1, name: "Veículos" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Remover filtro de veículos" })).toBeVisible();
  await expect(page.getByLabel("Filtrar veículos por estado")).toHaveValue("offline");
});

test("map keeps parked and idle labels and markers consistent for fresh stationary GPS", async ({ page }) => {
  await mockBackend(page, false, true, "developer", true);
  await signIn(page);
  await visitSection(page, "Mapa");

  await expect(page.locator(".device-card.parked .device-state-label"))
    .toHaveText("Parado");
  await expect(page.locator(".device-card.idle .device-state-label"))
    .toHaveText("Ocioso");
  await expect(page.locator(".vehicle-marker-inner.parked")).toHaveCount(1);
  await expect(page.locator(".vehicle-marker-inner.idle")).toHaveCount(1);
});

test("profile menu exposes profile and account management at 375px", async ({ page }) => {
  await mockBackend(page, false, true);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await page.locator(".profile-button").click();
  await expect(page.getByRole("menuitem", { name: "Editar perfil" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Gerir conta" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Gerir conta" }).click();
  await expect(page.getByRole("heading", { name: "Gerir conta" })).toBeVisible();
  await expect(page.getByText("Terminar todas as sessões")).toBeVisible();
});

test("user overview shows contact, visible vehicles and recent actions", async ({ page }) => {
  await mockBackend(page, false, true);
  await signIn(page);
  await visitSection(page, "Utilizadores");
  const auditRequest = page.waitForRequest((request) =>
    request.url().includes("/api/audit") &&
    new URL(request.url()).searchParams.get("userId") ===
      "00000000-0000-4000-8000-000000000021",
  );
  await page.locator(".user-card")
    .filter({ hasText: "Utilizador Norte" })
    .getByRole("button", { name: "Overview", exact: true })
    .click();

  await expect(page.getByRole("heading", {
    name: "Overview de Utilizador Norte",
  })).toBeVisible();
  await expect(page.getByText("+258 84 000 0021")).toBeVisible();
  await expect(page.locator(".user-overview-list").getByText("AB-123-CD")).toBeVisible();
  await expect(page.getByText("Utilizador atualizado")).toBeVisible();
  await auditRequest;
});

test("user avatar and name open the same overview and vehicles open their profile in Vehicles", async ({ page }) => {
  await mockBackend(page, false, true);
  await signIn(page);
  await visitSection(page, "Utilizadores");
  const userCard = page.locator(".user-card").filter({ hasText: "Utilizador Norte" });

  await userCard.locator(".user-overview-avatar").click();
  await expect(page.getByRole("heading", {
    name: "Overview de Utilizador Norte",
  })).toBeVisible();
  await page.getByRole("button", { name: "Fechar overview do utilizador" }).click();

  await userCard.locator(".user-overview-name").click();
  await expect(page.getByRole("heading", {
    name: "Overview de Utilizador Norte",
  })).toBeVisible();
  await page.getByRole("dialog")
    .getByRole("button", { name: "AB-123-CD" })
    .click();

  await expect(page.locator(".main-area").getByRole("heading", {
    level: 1,
    name: "Veículos",
  })).toBeVisible();
  await expect(page.getByRole("heading", { name: "AB-123-CD" })).toBeVisible();
  await expect(page.locator(".nav-item[aria-current='page']"))
    .toHaveText(/Veículos/);
});

test("user overview omits audit data without audit.view", async ({ page }) => {
  await mockBackend(page, false, true, "owner", false, ["users.manage"]);
  await signIn(page);
  await visitSection(page, "Utilizadores");
  let auditRequested = false;
  page.on("request", (request) => {
    if (request.url().includes("/api/audit") &&
        new URL(request.url()).searchParams.has("userId")) {
      auditRequested = true;
    }
  });
  await page.locator(".user-card")
    .filter({ hasText: "Utilizador Norte" })
    .getByRole("button", { name: "Overview", exact: true })
    .click();

  await expect(page.getByText(
    "Sem permissão para consultar ações recentes.",
  )).toBeVisible();
  expect(auditRequested).toBe(false);
});

test("owner can open the permissions tab and save an individual permission", async ({ page }) => {
  await mockBackend(page, false, true, "owner", false, ["users.manage"]);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await visitSection(page, "Utilizadores");
  const userCard = page.locator(".user-card").filter({ hasText: "Utilizador Norte" });
  await userCard.getByRole("button", { name: "Editar" }).click();

  const securityButtons = page.locator(
    ".user-password-actions .vehicle-form-actions button",
  );
  await expect(securityButtons).toHaveCount(3);
  const securityButtonBounds = await securityButtons.evaluateAll((buttons) =>
    buttons.map((button) => {
      const bounds = button.getBoundingClientRect();
      return {
        left: bounds.left,
        right: bounds.right,
        height: bounds.height,
        scrollWidth: button.scrollWidth,
        clientWidth: button.clientWidth,
      };
    }),
  );
  for (const bounds of securityButtonBounds) {
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(375);
    expect(bounds.height).toBeGreaterThanOrEqual(50);
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth + 1);
  }

  const permissionsTab = page.getByRole("tab", { name: "Permissões" });
  await expect(permissionsTab).toBeVisible();
  await permissionsTab.click();
  const permissionsPanel = page.locator("#user-edit-panel-permissions");
  await expect(permissionsPanel).toBeVisible();
  await permissionsPanel.getByLabel("Ver veículos").check();

  const permissionRequest = page.waitForRequest((request) =>
    request.method() === "PUT" &&
    request.url().endsWith("/api/access/users/00000000-0000-4000-8000-000000000021/permissions"),
  );
  await permissionsPanel.getByRole("button", { name: "Guardar permissões" }).click();
  const request = await permissionRequest;
  const payload = JSON.parse(request.postData() || "{}") as { permissions?: string[] };
  expect(payload.permissions).toContain("vehicles.view");
  await expect(page.getByText("Permissões do utilizador atualizadas.")).toBeVisible();
});

test("mini-link overspeed opens the alerts type filter at 375px", async ({ page }) => {
  await mockBackend(page, false, true);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await page.goto("/?tipo=overspeed");

  await expect(
    page.locator(".main-area").getByRole("heading", { level: 1, name: "Alertas" }),
  ).toBeVisible();
  await expect(page.getByLabel("Filtrar alertas por tipo")).toHaveValue("overspeed");
  await expect(page.getByText("Excesso de velocidade", { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);
});

test("speed rules are managed in Alerts and visible from the vehicle profile at 375px", async ({ page }) => {
  await mockBackend(
    page,
    false,
    true,
    "owner",
    true,
    ["vehicles.view", "vehicles.edit", "alerts.view", "trips.view"],
    true,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await visitSection(page, "Alertas");
  await page.getByRole("tab", { name: "Regras configuradas" }).click();

  await expect(page.getByRole("button", { name: "Criar alerta" })).toBeVisible();
  await expect(page.locator(".alert-rule-form")).toBeHidden();
  await page.getByRole("button", { name: "Criar alerta" }).click();
  await expect(page.getByLabel("Tipo de alerta")).toHaveValue("overspeed");
  await expect(page.getByLabel("Tipo de alerta").locator("option")).toHaveCount(1);
  await expect(page.locator(".alert-rule-form")).toBeVisible();
  await page.getByLabel("Limite de velocidade em km/h").fill("120");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(page.getByText("Regra de excesso de velocidade guardada.")).toBeVisible();
  await expect(
    page.locator(".alert-rule-item").filter({ hasText: "EF-456-GH" }),
  ).toContainText("120 km/h");
  await expect(page.locator(".alert-rule-form")).toBeHidden();

  await expect(
    page.locator(".alert-rule-item").filter({ hasText: "AB-123-CD" }),
  ).toContainText("85 km/h");
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);

  await visitSection(page, "Veículos");
  await page.locator(".vehicle-row")
    .filter({ hasText: "AB-123-CD" })
    .getByRole("button", { name: "Ficha" })
    .click();
  await page.getByRole("tab", { name: "Alertas" }).click();
  await expect(page.getByText("85 km/h", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);

  await page.getByRole("button", { name: "Fechar ficha do veículo" }).click();
  await page.locator(".vehicle-row")
    .filter({ hasText: "AB-123-CD" })
    .getByRole("button", { name: "Editar" })
    .click();
  await expect(page.getByRole("region", { name: "Alertas do veículo" }))
    .toContainText("85 km/h · regra do veículo");
});

test("vehicle edit reports when no alert rules are configured", async ({ page }) => {
  await mockBackend(page, false, true);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await visitSection(page, "Veículos");

  await page.locator(".vehicle-row")
    .filter({ hasText: "AB-123-CD" })
    .getByRole("button", { name: "Editar" })
    .click();

  await expect(page.getByRole("region", { name: "Alertas do veículo" }))
    .toContainText("Sem alertas configurados");
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);
});

test("speed rule save reports when the API does not confirm persistence", async ({ page }) => {
  await mockBackend(
    page,
    false,
    true,
    "owner",
    true,
    ["vehicles.view", "vehicles.edit", "alerts.view", "trips.view"],
    true,
    true,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await visitSection(page, "Alertas");
  await page.getByRole("tab", { name: "Regras configuradas" }).click();
  await page.getByRole("button", { name: "Criar alerta" }).click();
  await page.getByLabel("Limite de velocidade em km/h").fill("120");
  await page.getByRole("button", { name: "Guardar regra" }).click();

  await expect(
    page.getByRole("alert").filter({ hasText: "A API não confirmou o limite guardado" }),
  ).toBeVisible();
  await expect(
    page.locator(".alert-rule-item").filter({ hasText: "EF-456-GH" }),
  ).toHaveCount(0);
});

test("manager does not see the overview audit mini-link", async ({ page }) => {
  await mockBackend(page, false, false, "manager");
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await expect(page.getByRole("button", { name: "Ver auditoria" })).not.toBeVisible();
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
