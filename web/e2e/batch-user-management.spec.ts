import { expect, test, type Page } from "@playwright/test";

const organizationId = "11111111-1111-4111-8111-111111111111";
const planId = "22222222-2222-4222-8222-222222222222";

async function setup(page: Page, role: "owner" | "developer") {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token", refresh_token: "playwright-refresh-token",
      token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "test-user", aud: "authenticated", role: "authenticated", email: "test@example.test",
        app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: new Date().toISOString() },
    }));
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({ json: { id: "test-user", aud: "authenticated", role: "authenticated" } }));
  await page.route("**/mock-api/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/mock-api", "");
    let response: unknown = [];
    if (path === "/api/access/me") response = {
      role, displayName: "Teste", deviceIds: [101, 102],
      effectivePermissions: ["users.manage", "vehicles.view", "trips.view", "reports.export", "trips.export"],
      playbackMaxDays: 0, accessBlockedReason: null,
    };
    else if (path === "/api/devices") response = [{ id: 101, name: "Viatura Norte" }, { id: 102, name: "Viatura Sul" }];
    else if (path === "/api/organizations") response = [{ id: organizationId, name: "Empresa", status: "active", kind: "owner" }];
    else if (path === "/api/plans") response = [{ id: planId, name: "Plano ativo", status: "active", code: "active" }, { id: "inactive", name: "Plano inativo", status: "inactive" }];
    else if (path === "/api/access/role-presets") response = {
      organizationId, presets: [
        { role: "manager", source: "organization", permissions: ["trips.view"] },
        { role: "dispatcher", source: "base", permissions: [] },
        { role: "viewer", source: "base", permissions: [] },
      ],
    };
    else if (path.startsWith("/api/access/role-presets/")) response = { affectedUsersCount: 2 };
    else if (path === "/api/reports/trips/batch") response = {
      tripsByDevice: { 101: [{ deviceId: 101, startTime: "2026-01-01T10:00:00Z", endTime: "2026-01-01T11:00:00Z", distance: 5000, duration: 3600000, averageSpeed: 2, maxSpeed: 10 }] },
      failedDeviceIds: [102],
    };
    else if (path === "/api/reports/trips") response = [];
    else if (path === "/api/reports/stops") response = [{ duration: 600000 }];
    else if (path === "/api/access/users" && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      response = { id: "new-user", email: body.email, displayName: body.displayName, role: body.role, deviceIds: [], organizationId };
    }
    await route.fulfill({ status: 200, json: response });
  });
}

test("batch trips preserve successful vehicles and label partial totals", async ({ page }) => {
  await setup(page, "owner");
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await page.getByRole("button", { name: "Todos os veículos visíveis" }).click();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips/batch"));
  await page.getByRole("button", { name: "Aplicar veículos" }).click();
  const url = new URL((await request).url());
  expect(url.searchParams.getAll("deviceIds")).toEqual(["101", "102"]);
  const summary = page.getByLabel("Resumo consolidado");
  await expect(summary).toContainText("Viagens válidas: 1");
  await expect(summary).toContainText("Distância: 5.00 km");
  await expect(summary).toContainText("Tempo em movimento: 60 min");
  await expect(summary).toContainText("Tempo parado: —");
  await expect(summary).toContainText("Viatura Sul");
  await expect(summary).toContainText("totais são parciais");
  await expect(page.locator(".trip-item").filter({ hasText: "Viatura Norte" })).toContainText("Máx. 18.5 km/h");
  await expect(page.getByRole("button", { name: "CSV" })).toBeDisabled();
});

test("single vehicle reports include deviceId, stop time and unavailable maximum speed", async ({ page }) => {
  await setup(page, "owner");
  await page.route("**/mock-api/api/reports/trips?**", async (route) => {
    await route.fulfill({ json: [{
      deviceId: Number(new URL(route.request().url()).searchParams.get("deviceId")),
      startTime: "2026-01-01T10:00:00Z", endTime: "2026-01-01T11:00:00Z",
      distance: 2000, duration: 3600000, averageSpeed: 1, maxSpeed: 0,
    }] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await page.getByLabel("Viatura Norte").uncheck();
  await page.getByLabel("Viatura Sul").check();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips?") && new URL(req.url()).searchParams.get("deviceId") === "102");
  await page.getByRole("button", { name: "Aplicar veículos" }).click();
  expect(new URL((await request).url()).searchParams.get("deviceId")).toBe("102");
  await expect(page.getByLabel("Resumo consolidado")).toContainText("Tempo parado: 10 min");
  await expect(page.locator(".trip-item")).toContainText("Máx. — km/h");
});

test("all visible vehicles is unavailable above the 50 vehicle limit", async ({ page }) => {
  await setup(page, "owner");
  await page.route("**/mock-api/api/devices", (route) => route.fulfill({
    json: Array.from({ length: 51 }, (_, index) => ({ id: index + 1, name: `Veículo ${index + 1}` })),
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await expect(page.getByRole("button", { name: "Todos os veículos visíveis" })).toBeDisabled();
  await expect(page.getByText("Mais de 50 veículos visíveis", { exact: false })).toBeVisible();
});

test("all visible vehicles sends exactly 50 deviceIds", async ({ page }) => {
  await setup(page, "owner");
  await page.route("**/mock-api/api/devices", (route) => route.fulfill({
    json: Array.from({ length: 50 }, (_, index) => ({ id: index + 1, name: `Veículo ${index + 1}` })),
  }));
  await page.route("**/mock-api/api/reports/trips/batch?**", (route) => route.fulfill({
    json: { tripsByDevice: Object.fromEntries(Array.from({ length: 50 }, (_, index) => [index + 1, []])), failedDeviceIds: [] },
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await page.getByRole("button", { name: "Todos os veículos visíveis" }).click();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips/batch"));
  await page.getByRole("button", { name: "Aplicar veículos" }).click();
  expect(new URL((await request).url()).searchParams.getAll("deviceIds")).toHaveLength(50);
  await expect(page.getByLabel("Resumo consolidado")).toContainText("Tempo parado: 500 min");
});

test("owner edits role presets and cannot create sub-organizations", async ({ page }) => {
  await setup(page, "owner");
  await page.goto("/");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await page.getByRole("button", { name: "Permissões por Papel" }).click();
  const manager = page.locator("fieldset").filter({ has: page.getByText("Gestor", { exact: true }) });
  await manager.getByLabel("Ver mapa e posições").check();
  const request = page.waitForRequest((req) => req.url().endsWith("/api/access/role-presets/manager") && req.method() === "PUT");
  await manager.getByRole("button", { name: "Guardar Gestor" }).click();
  expect((await request).postDataJSON()).toEqual({ permissions: ["trips.view", "map.view"] });
  await expect(page.getByText("Utilizadores afetados: 2", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Fechar permissões por papel" }).click();
  await page.getByRole("tab", { name: "Organizações" }).click();
  await expect(page.getByRole("button", { name: "Nova organização" })).toHaveCount(0);
});

test("developer creates an Admin with an active plan and no assigned vehicles", async ({ page }) => {
  await setup(page, "developer");
  await page.goto("/");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await page.getByRole("button", { name: "Novo utilizador", exact: true }).first().click();
  const form = page.locator(".user-create-modal");
  await form.locator('[name="displayName"]').fill("Admin teste");
  await form.locator('[name="email"]').fill("admin@example.test");
  await form.locator('[name="role"]').selectOption("owner");
  await expect(form.getByText("A organização será criada automaticamente", { exact: false })).toBeVisible();
  await expect(form.locator('[name="planId"] option')).toHaveCount(2);
  await form.locator('[name="planId"]').selectOption(planId);
  await form.locator('[name="password"]').fill("password-12345");
  await form.locator('[name="passwordConfirmation"]').fill("password-12345");
  const request = page.waitForRequest((req) => req.url().endsWith("/api/access/users") && req.method() === "POST");
  await form.getByRole("button", { name: "Criar utilizador" }).click();
  expect((await request).postDataJSON()).toMatchObject({ role: "owner", planId, deviceIds: [] });
  expect((await request).postDataJSON()).not.toHaveProperty("organizationId");
});
