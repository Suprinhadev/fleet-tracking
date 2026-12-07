import { expect, test, type Page } from "@playwright/test";

type Vehicle = {
  id: number;
  name: string;
  speedLimitKmh?: number | null;
};

const initialVehicles: Vehicle[] = [
  { id: 101, name: "Viatura Norte", speedLimitKmh: 90 },
  { id: 102, name: "Viatura Sul", speedLimitKmh: null },
  { id: 103, name: "Viatura CentroComUmNomeLongoSemEspacosParaTestarLayout" },
];

async function mockDashboard(page: Page, options: {
  role?: string;
  permissions?: string[];
  confirmUpdate?: boolean;
} = {}) {
  let vehicles = initialVehicles.map((vehicle) => ({ ...vehicle }));
  const updates: Array<{ id: number; speedLimitKmh: number | null }> = [];
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "speed-test",
        aud: "authenticated",
        role: "authenticated",
        email: "speed@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/api/live")) return originalFetch(input, init);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (event: Event) => {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify((event as CustomEvent).detail)}\n\n`));
          };
          window.addEventListener("test-live-event", send);
          document.documentElement.dataset.testLiveReady = "true";
          init?.signal?.addEventListener("abort", () => {
            window.removeEventListener("test-live-event", send);
            delete document.documentElement.dataset.testLiveReady;
            controller.close();
          }, { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "speed-test", aud: "authenticated", role: "authenticated", email: "speed@example.test" },
  }));
  await page.route("**/mock-api/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    const update = path.match(/^\/api\/devices\/(\d+)$/);
    if (update) {
      expect(request.method()).toBe("PUT");
      expect(request.headers().authorization).toBe("Bearer playwright-access-token");
      const { speedLimitKmh } = request.postDataJSON() as { speedLimitKmh: number | null };
      const id = Number(update[1]);
      updates.push({ id, speedLimitKmh });
      if (options.confirmUpdate === false) return route.fulfill({ status: 200, json: { id } });
      vehicles = vehicles.map((vehicle) => vehicle.id === id ? { ...vehicle, speedLimitKmh } : vehicle);
      return route.fulfill({ status: 200, json: { id, speedLimitKmh } });
    }
    expect(request.method()).toBe("GET");
    const response = path === "/api/access/me"
      ? {
          role: options.role ?? "owner",
          displayName: "Utilizador de teste",
          deviceIds: vehicles.map((vehicle) => vehicle.id),
          effectivePermissions: options.permissions ?? ["map.view", "vehicles.view", "vehicles.edit", "alerts.view"],
          planCode: "complete",
          playbackMaxDays: 0,
          accessBlockedReason: null,
        }
      : path === "/api/devices"
        ? vehicles
        : path === "/api/notifications/channels"
          ? { inApp: true, browser: true, email: false, whatsapp: false }
          : [];
    return route.fulfill({ status: 200, json: response });
  });
  return updates;
}

async function openSpeedLimits(page: Page) {
  await page.goto("/?section=alerts");
  await page.getByRole("tab", { name: "Limite de velocidade" }).click();
  await expect(page.getByRole("heading", { name: "Limites de velocidade" })).toBeVisible();
}

test("shows individual limits and permits setting, changing and clearing them", async ({ page }) => {
  const updates = await mockDashboard(page);
  await openSpeedLimits(page);
  const workspace = page.locator(".speed-rule-workspace");
  const north = workspace.locator(".alert-card").filter({ hasText: "Viatura Norte" });
  const south = workspace.locator(".alert-card").filter({ hasText: "Viatura Sul" });
  const centre = workspace.locator(".alert-card").filter({ hasText: "Viatura Centro" });
  await expect(north).toContainText("90 km/h");
  await expect(south).toContainText("Sem limite configurado");
  await expect(centre).toContainText("Sem limite configurado");
  await expect(workspace).not.toContainText("80 km/h");
  await expect(workspace).toContainText("Outros limites do Traccar podem aplicar-se.");

  await south.getByRole("button", { name: "Editar" }).click();
  const input = page.getByLabel("Limite de velocidade em km/h");
  await expect(input).toHaveValue("");
  await expect(input).toHaveAttribute("placeholder", "Sem limite configurado");
  await input.fill("1");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(south).toContainText("1 km/h");

  await south.getByRole("button", { name: "Editar" }).click();
  await input.fill("300");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(south).toContainText("300 km/h");

  await south.getByRole("button", { name: "Editar" }).click();
  await input.fill("");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(south).toContainText("Sem limite configurado");

  await north.getByRole("button", { name: "Editar" }).click();
  await page.getByRole("button", { name: "Remover limite" }).click();
  await expect(north).toContainText("Sem limite configurado");
  expect(updates).toEqual([
    { id: 102, speedLimitKmh: 1 },
    { id: 102, speedLimitKmh: 300 },
    { id: 102, speedLimitKmh: null },
    { id: 101, speedLimitKmh: null },
  ]);
});

test("rejects values outside the integer range before sending a request", async ({ page }) => {
  const updates = await mockDashboard(page);
  await openSpeedLimits(page);
  await page.locator(".alert-card").filter({ hasText: "Viatura Sul" }).getByRole("button", { name: "Editar" }).click();
  const input = page.getByLabel("Limite de velocidade em km/h");
  for (const value of ["0", "301", "1.5"]) {
    await input.fill(value);
    await page.getByRole("button", { name: "Guardar regra" }).click();
    expect(await input.evaluate((element: HTMLInputElement) => element.validity.valid)).toBe(false);
  }
  expect(updates).toEqual([]);
});

test("allows the developer to edit vehicle limits", async ({ page }) => {
  const updates = await mockDashboard(page, { role: "developer", permissions: ["alerts.view", "vehicles.view"] });
  await openSpeedLimits(page);
  const north = page.locator(".speed-rule-workspace .alert-card").filter({ hasText: "Viatura Norte" });
  await north.getByRole("button", { name: "Editar" }).click();
  await page.getByLabel("Limite de velocidade em km/h").fill("100");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(north).toContainText("100 km/h");
  expect(updates).toEqual([{ id: 101, speedLimitKmh: 100 }]);
});

for (const { role, edit } of [
  { role: "manager", edit: true },
  { role: "viewer", edit: true },
  { role: "owner", edit: false },
]) {
  test(`shows read-only limits for ${role} with vehicles.edit=${edit}`, async ({ page }) => {
    await mockDashboard(page, {
      role,
      permissions: ["alerts.view", "vehicles.view", ...(edit ? ["vehicles.edit"] : [])],
    });
    await openSpeedLimits(page);
    const workspace = page.locator(".speed-rule-workspace");
    await expect(workspace).toContainText("Modo apenas leitura");
    await expect(workspace).toContainText("90 km/h");
    await expect(workspace.getByRole("button", { name: /Editar|Configurar limite|Guardar regra|Remover limite/ })).toHaveCount(0);
  });
}

test("does not claim there are no vehicles when the user cannot view them", async ({ page }) => {
  await mockDashboard(page, { role: "manager", permissions: ["alerts.view"] });
  await openSpeedLimits(page);
  const workspace = page.locator(".speed-rule-workspace");
  await expect(workspace).toContainText("Não tem permissão para consultar veículos.");
  await expect(workspace).not.toContainText("Não há veículos disponíveis.");
});

test("shows a loading failure rather than an empty vehicle list", async ({ page }) => {
  await mockDashboard(page);
  await page.route("**/mock-api/api/devices", (route) => route.fulfill({ status: 500, json: { error: "failure" } }));
  await openSpeedLimits(page);
  const workspace = page.locator(".speed-rule-workspace");
  await expect(workspace.getByRole("alert")).toContainText("Dados indisponíveis no momento.");
  await expect(workspace).not.toContainText("Não há veículos disponíveis.");
});

test("does not update the list if the API does not confirm the value", async ({ page }) => {
  const updates = await mockDashboard(page, { confirmUpdate: false });
  await openSpeedLimits(page);
  const north = page.locator(".speed-rule-workspace .alert-card").filter({ hasText: "Viatura Norte" });
  await north.getByRole("button", { name: "Editar" }).click();
  await page.getByLabel("Limite de velocidade em km/h").fill("100");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(page.locator(".speed-rule-feedback")).toContainText("A API não confirmou o limite guardado");
  await expect(north).toContainText("90 km/h");
  expect(updates).toEqual([{ id: 101, speedLimitKmh: 100 }]);
});

test("keeps a confirmed limit when an older refresh or live device arrives", async ({ page }) => {
  await mockDashboard(page);
  await openSpeedLimits(page);
  const north = page.locator(".speed-rule-workspace .alert-card").filter({ hasText: "Viatura Norte" });
  await expect(north).toContainText("90 km/h");
  await expect(page.locator("html")).toHaveAttribute("data-test-live-ready", "true");
  let refreshStarted = false;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/mock-api/api/devices", async (route) => {
    refreshStarted = true;
    await held;
    await route.fulfill({ status: 200, json: initialVehicles });
  });
  await page.getByRole("button", { name: "Actualizar dados" }).click();
  await expect.poll(() => refreshStarted).toBe(true);
  await north.getByRole("button", { name: "Editar" }).click();
  await page.getByLabel("Limite de velocidade em km/h").fill("100");
  await page.getByRole("button", { name: "Guardar regra" }).click();
  await expect(north).toContainText("100 km/h");
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-live-event", {
      detail: { devices: [{ id: 101, name: "Viatura Norte live" }] },
    }));
  });
  await expect(north).toContainText("Viatura Norte live");
  await expect(north).toContainText("100 km/h");
  release();
  await expect(page.getByRole("button", { name: "Actualizar dados" })).toBeEnabled();
  await expect(north).toContainText("100 km/h");
});

for (const width of [375, 320]) {
  test(`keeps the speed-limit workspace within ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await mockDashboard(page);
    await openSpeedLimits(page);
    await page.locator(".speed-rule-workspace .alert-card").filter({ hasText: "Viatura Sul" }).getByRole("button", { name: "Editar" }).click();
    for (const element of await page.locator(".speed-rule-workspace .alert-card, .speed-rule-form, .speed-rule-form input, .speed-rule-form select, .speed-rule-workspace button").all()) {
      const box = await element.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
