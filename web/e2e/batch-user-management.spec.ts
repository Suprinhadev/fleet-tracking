import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const organizationId = "11111111-1111-4111-8111-111111111111";
const planId = "22222222-2222-4222-8222-222222222222";

async function setup(page: Page, role: "owner" | "developer") {
  let createdUser: { id: string; email: string; displayName: string; role: string; deviceIds: number[]; organizationId: string; playbackMaxDays: number; sensitivePermissions: string[] } | null = null;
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
    else if (path === "/api/devices") response = [{ id: 101, name: "Viatura Norte", plate: "AAA 001" }, { id: 102, name: "Viatura Sul", plate: "BBB 002" }];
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
      createdUser = { id: "new-user", email: body.email, displayName: body.displayName, role: body.role, deviceIds: [], organizationId, playbackMaxDays: 7, sensitivePermissions: [] };
      response = createdUser;
    }
    else if (path === "/api/access/users" && createdUser) response = [createdUser];
    else if (path === "/api/access/users/new-user/permissions" && route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      response = { permissions: body.permissions, sensitive_permissions: body.sensitivePermissions, playback_max_days: body.playbackMaxDays };
    }
    await route.fulfill({ status: 200, json: response });
  });
}

test("batch trips preserve successful vehicles and label partial totals", async ({ page }) => {
  await setup(page, "owner");
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await page.locator(".trip-device-picker summary").click();
  await expect(page.getByLabel("AAA 001")).toBeChecked();
  await expect(page.getByLabel("BBB 002")).toBeChecked();
  await page.getByRole("button", { name: "Selecionar todos", exact: true }).click();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips/batch"));
  await page.getByRole("button", { name: "Aplicar veículos" }).click();
  const url = new URL((await request).url());
  expect(url.searchParams.getAll("deviceIds")).toEqual(["101", "102"]);
  await expect(page.locator(".trips-metrics .metric-card").filter({
    has: page.locator(".metric-card-label").filter({ hasText: /^Viagens$/ }),
  })).toContainText("1");
  await expect(page.locator(".trips-metrics .metric-card").filter({
    has: page.locator(".metric-card-label").filter({ hasText: /^Distância$/ }),
  })).toContainText("5.00 km");
  await expect(page.locator(".trips-metrics .metric-card").filter({ hasText: "Tempo em movimento" })).toContainText("1 h 0 min");
  await expect(page.locator(".trips-metrics .metric-card").filter({ hasText: "Tempo parado" })).toContainText("—");
  await expect(page.getByRole("status").filter({ hasText: "Viatura Sul" })).toContainText("totais são parciais");
  await expect(page.getByLabel("Resumo consolidado")).toHaveCount(0);
  await expect(page.locator(".trip-item").filter({ hasText: "Viatura Norte" })).toContainText("Máx. 18.5 km/h");
  await expect(page.locator(".trip-list")).not.toContainText("0 viagens");
  const summaryTrigger = page.getByRole("button", { name: "Resumo", exact: true });
  await summaryTrigger.click();
  const summary = page.getByRole("dialog", { name: "Resumo por veículo" });
  await expect(summary).toContainText("Viatura Norte");
  await expect(summary).toContainText("1 viagens · 5.00 km");
  await expect(summary).toContainText("Viatura Sul");
  await expect(summary).toContainText("Dados indisponíveis");
  await page.keyboard.press("Escape");
  await expect(summary).toHaveCount(0);
  await expect(summaryTrigger).toBeFocused();
  await page.getByText("Exportar", { exact: true }).click();
  await expect(page.getByRole("button", { name: "CSV" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "PDF" })).toBeEnabled();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV" }).click();
  const csv = await readFile(await (await downloadPromise).path());
  expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(csv.toString("utf8")).toContain('"Viatura Norte","AAA 001"');
  expect(csv.toString("utf8")).toContain('"Viatura Sul","BBB 002",,,,"Dados indisponíveis"');
  expect(csv.toString("utf8")).toContain("totais são parciais");
  await page.evaluate(() => { window.print = () => { document.body.dataset.printRequested = "yes"; }; });
  await page.getByText("Exportar", { exact: true }).click();
  await page.getByRole("button", { name: "PDF" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-print-requested", "yes");
  await page.emulateMedia({ media: "print" });
  const report = page.locator(".trip-print-report");
  await expect(report).toBeVisible();
  await expect(report.getByRole("img", { name: "Ai Connect" })).toBeVisible();
  await expect.poll(() => report.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(report).toContainText("Viatura Norte · AAA 001");
  await expect(report).toContainText("Viatura Sul · BBB 002");
  await expect(report).toContainText("Dados indisponíveis");
  await expect(report).toContainText("totais são parciais");
  expect((await page.pdf({ format: "A4", printBackground: true })).subarray(0, 5).toString()).toBe("%PDF-");
  await page.emulateMedia({ media: "screen" });
  await page.getByText("Exportar", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".trip-export-actions")).not.toHaveAttribute("open");
  await expect(page.locator(".trip-export-actions summary")).toBeFocused();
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
  await page.locator(".trip-device-picker summary").click();
  await page.getByLabel("AAA 001").uncheck();
  await page.getByLabel("BBB 002").check();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips?") && new URL(req.url()).searchParams.get("deviceId") === "102");
  await page.getByRole("button", { name: "Aplicar veículos" }).click();
  expect(new URL((await request).url()).searchParams.get("deviceId")).toBe("102");
  await expect(page.locator(".trips-metrics .metric-card").filter({ hasText: "Tempo parado" })).toContainText("10 min");
  await expect(page.locator(".trip-item")).toContainText("Máx. — km/h");
  await page.getByText("Exportar", { exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV" }).click();
  expect((await downloadPromise).suggestedFilename()).toMatch(/\.csv$/);
  await page.evaluate(() => { window.print = () => { document.body.dataset.printRequested = "yes"; }; });
  await page.getByText("Exportar", { exact: true }).click();
  await page.getByRole("button", { name: "PDF" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-print-requested", "yes");
});

test("all visible vehicles are selected above the limit without sending an oversized batch", async ({ page }) => {
  await setup(page, "owner");
  await page.route("**/mock-api/api/devices", (route) => route.fulfill({
    json: Array.from({ length: 51 }, (_, index) => ({ id: index + 1, name: `Veículo ${index + 1}` })),
  }));
  let batchRequests = 0;
  page.on("request", (request) => { if (request.url().includes("/api/reports/trips/batch")) batchRequests += 1; });
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await expect(page.getByText("Selecione entre 1 e 50 veículos.")).toBeVisible();
  await page.locator(".trip-device-picker summary").click();
  await expect(page.locator(".trip-device-picker input:checked")).toHaveCount(51);
  expect(batchRequests).toBe(0);
  await expect(page.getByRole("button", { name: "Selecionar todos", exact: true })).toBeEnabled();
  await expect(page.getByText("Limite: 50 veículos por relatório.")).toHaveCount(0);
  await page.getByLabel("Veículo 51", { exact: true }).uncheck();
  await page.getByLabel("Veículo 51", { exact: true }).click();
  await expect(page.getByLabel("Veículo 51", { exact: true })).not.toBeChecked();
  await expect(page.getByText("Limite: 50 veículos por relatório.")).toBeVisible();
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
  await page.locator(".trip-device-picker summary").click();
  await page.getByRole("button", { name: "Selecionar todos", exact: true }).click();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips/batch"));
  await page.getByRole("button", { name: "Aplicar veículos" }).click();
  expect(new URL((await request).url()).searchParams.getAll("deviceIds")).toHaveLength(50);
  await expect(page.locator(".trips-metrics .metric-card").filter({ hasText: "Tempo parado" })).toContainText("8 h 20 min");
});

test("compact trip picker remains usable on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await setup(page, "owner");
  await page.goto("/?section=trips");
  const picker = page.locator(".trip-device-picker");
  await expect(picker.locator("summary")).toBeVisible();
  const closed = await picker.boundingBox();
  expect(closed?.height).toBeLessThanOrEqual(60);
  await picker.locator("summary").click();
  await picker.getByRole("button", { name: "Selecionar todos", exact: true }).click();
  const request = page.waitForRequest((req) => req.url().includes("/api/reports/trips/batch"));
  await picker.getByRole("button", { name: "Aplicar veículos" }).click();
  expect(new URL((await request).url()).searchParams.getAll("deviceIds")).toEqual(["101", "102"]);
  await expect(picker).not.toHaveAttribute("open");
});

test("trip controls sit above the metrics and export stays in the heading", async ({ page }) => {
  await setup(page, "developer");
  await page.route("**/mock-api/api/access/me", (route) => route.fulfill({ json: {
    role: "developer", displayName: "Teste", deviceIds: [101, 102],
    effectivePermissions: ["vehicles.view", "trips.view", "playback.view", "reports.export", "trips.export"],
    playbackMaxDays: 31, accessBlockedReason: null,
  } }));
  await page.goto("/?section=trips");
  const toolbar = page.locator(".trips-toolbar");
  const metrics = page.locator(".trips-metrics");
  await expect(toolbar.locator(".trip-device-picker")).toBeVisible();
  await expect(page.locator(".page-heading").getByText("Exportar", { exact: true })).toBeVisible();
  await expect(page.locator(".page-heading").getByRole("button", { name: "Resumo", exact: true })).toBeVisible();
  const summaryBox = await page.locator(".trip-summary-trigger").boundingBox();
  const exportBox = await page.locator(".trip-export-actions summary").boundingBox();
  expect(summaryBox!.y).toBe(exportBox!.y);
  expect(summaryBox!.height).toBe(exportBox!.height);
  expect((await toolbar.boundingBox())!.y).toBeLessThan((await metrics.boundingBox())!.y);
  expect(await page.locator(".trips-filters .trip-device-picker").count()).toBe(0);
  const periods = toolbar.locator(".period-tabs button");
  await expect(periods).toHaveCount(4);
  const boxes = await periods.evaluateAll((buttons) => buttons.map((button) => {
    const box = button.getBoundingClientRect();
    return { top: box.top, scrollWidth: button.scrollWidth, width: button.clientWidth };
  }));
  expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
  expect(boxes.every((box) => box.scrollWidth <= box.width)).toBe(true);
});

test("trip picker supports clear, select all, outside click and resets on reopening trips", async ({ page }) => {
  await setup(page, "owner");
  await page.goto("/");
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  const picker = page.locator(".trip-device-picker");
  await expect(picker.locator("summary")).toContainText("Veículos selecionados (2)");
  await picker.locator("summary").click();
  await picker.getByRole("button", { name: "Desselecionar todos" }).click();
  await expect(picker.locator("input:checked")).toHaveCount(0);
  await expect(picker).toHaveAttribute("open", "");
  await picker.getByRole("button", { name: "Aplicar veículos" }).click();
  await expect(page.getByText("Selecione entre 1 e 50 veículos.")).toBeVisible();
  await expect(page.getByLabel("Resumo por veículo")).toHaveCount(0);
  await picker.locator("summary").click();
  await picker.getByRole("button", { name: "Selecionar todos", exact: true }).click();
  await expect(picker.locator("input:checked")).toHaveCount(2);
  await page.locator(".page-heading h1").click();
  await expect(picker).not.toHaveAttribute("open");
  await picker.locator("summary").click();
  await page.getByLabel("AAA 001").uncheck();
  await expect(picker.locator("summary")).toContainText("Veículos selecionados (1)");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await page.getByRole("button", { name: "Viagens", exact: true }).click();
  await expect(picker.locator("summary")).toContainText("Veículos selecionados (2)");
});

test("refresh waits for devices without showing a selection error", async ({ page }) => {
  await setup(page, "owner");
  let releaseDevices: () => void = () => {};
  const devicesReady = new Promise<void>((resolve) => { releaseDevices = resolve; });
  await page.route("**/mock-api/api/devices", async (route) => {
    await devicesReady;
    await route.fulfill({ json: [{ id: 101, name: "Viatura Norte" }, { id: 102, name: "Viatura Sul" }] });
  });
  const request = page.waitForRequest((req) => req.url().endsWith("/api/devices"));
  await page.goto("/?section=trips");
  await request;
  await expect(page.locator(".trip-device-picker summary")).toContainText("Veículos selecionados (0)");
  await expect(page.getByText("Selecione entre 1 e 50 veículos.")).toHaveCount(0);
  releaseDevices();
  await expect(page.locator(".trip-device-picker summary")).toContainText("Veículos selecionados (2)");
  await expect(page.locator(".trip-item").first()).toBeVisible();
  await expect(page.getByText("Selecione entre 1 e 50 veículos.")).toHaveCount(0);
});

test("trip picker keeps actions visible while showing more vehicles", async ({ page }) => {
  await setup(page, "owner");
  await page.route("**/mock-api/api/devices", (route) => route.fulfill({
    json: Array.from({ length: 10 }, (_, index) => ({ id: index + 1, name: `Veículo ${index + 1}` })),
  }));
  await page.goto("/?section=trips");
  const picker = page.locator(".trip-device-picker");
  await expect(picker.locator("summary")).toContainText("Veículos selecionados (10)");
  await picker.locator("summary").click();
  const menu = await picker.locator(".trip-device-menu").boundingBox();
  const options = await picker.locator(".trip-device-options").boundingBox();
  const apply = await picker.getByRole("button", { name: "Aplicar veículos" }).boundingBox();
  expect(options!.height).toBeGreaterThan(130);
  expect(menu!.height).toBeLessThanOrEqual(320);
  expect(apply!.y + apply!.height).toBeLessThanOrEqual(menu!.y + menu!.height);
});

test("multi-page trip PDF suppresses automatic browser headers and footers", async ({ page }) => {
  await setup(page, "owner");
  await page.route("**/mock-api/api/reports/trips/batch?**", (route) => route.fulfill({
    json: {
      tripsByDevice: { 101: Array.from({ length: 100 }, (_, index) => ({
        deviceId: 101, startTime: "2026-01-01T10:00:00Z", endTime: "2026-01-01T11:00:00Z",
        startPositionId: index + 1, distance: 5000, duration: 3600000, averageSpeed: 2, maxSpeed: 10,
      })), 102: [] },
      failedDeviceIds: [],
    },
  }));
  await page.goto("/?section=trips");
  await expect(page.locator(".trip-item")).toHaveCount(100, { timeout: 15_000 });
  await page.emulateMedia({ media: "print" });
  await page.clock.setFixedTime(new Date("2026-01-01T12:00:00Z"));
  await page.evaluate(() => document.fonts.ready);
  const options = { format: "A4" as const, preferCSSPageSize: true, printBackground: true };
  const withoutHeaders = await page.pdf({ ...options, displayHeaderFooter: false });
  const withHeaders = await page.pdf({ ...options, displayHeaderFooter: true });
  expect((withHeaders.toString("latin1").match(/\/Type \/Page\b/g) || []).length).toBeGreaterThan(1);
  expect(withHeaders.length).toBe(withoutHeaders.length);
});

test("sidebar organizations opens the existing organizations tab", async ({ page }) => {
  await setup(page, "owner");
  await page.goto("/");
  const sidebar = page.locator("#fleet-sidebar");
  await expect(sidebar.getByText("Operação", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("Frota", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("Administração", { exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: "Organizações", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Organizações" })).toHaveAttribute("aria-selected", "true");
  await expect(sidebar.getByRole("button", { name: "Organizações", exact: true })).toHaveAttribute("aria-current", "page");
});

test("owner edits role presets and cannot create sub-organizations", async ({ page }) => {
  await setup(page, "owner");
  await page.goto("/");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await expect(page.locator(".page-heading").getByRole("button", { name: "Permissões por Papel" })).toBeVisible();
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
  await expect(page.getByRole("button", { name: "Permissões por Papel" })).toHaveCount(0);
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
  await expect(form.getByText("Veículos atribuídos", { exact: true })).toHaveCount(0);
  await expect(form.locator('[name="planId"] option')).toHaveCount(2);
  const planBox = await form.locator('[name="planId"]').boundingBox();
  const passwordBox = await form.locator('[name="password"]').boundingBox();
  expect(planBox && passwordBox && Math.abs(planBox.y - passwordBox.y)).toBeLessThanOrEqual(1);
  await form.locator('[name="planId"]').selectOption(planId);
  await form.locator('[name="password"]').fill("password-12345");
  await form.locator('[name="passwordConfirmation"]').fill("password-12345");
  const request = page.waitForRequest((req) => req.url().endsWith("/api/access/users") && req.method() === "POST");
  await form.getByRole("button", { name: "Criar utilizador" }).click();
  expect((await request).postDataJSON()).toMatchObject({ role: "owner", planId, deviceIds: [] });
  expect((await request).postDataJSON()).not.toHaveProperty("organizationId");
});

test("developer suspends and reactivates an organization after confirmation", async ({ page }) => {
  await setup(page, "developer");
  await page.route(`**/mock-api/api/organizations/${organizationId}`, async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: { id: organizationId, status: body.status } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await page.getByRole("tab", { name: "Organizações" }).click();
  const card = page.locator(".organizations-list article").filter({ hasText: "Empresa" });
  await expect(page.getByRole("button", { name: "Eliminar organização" })).toHaveCount(0);
  await expect(page.getByText("Eliminação indisponível", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Ativas (1)" })).toHaveAttribute("aria-selected", "true");
  await card.getByRole("button", { name: "Suspender" }).click();
  const suspend = page.waitForRequest((req) => req.url().endsWith(`/api/organizations/${organizationId}`) && req.method() === "PUT");
  await page.getByRole("alertdialog").getByRole("button", { name: "Suspender", exact: true }).click();
  expect((await suspend).postDataJSON()).toEqual({ status: "suspended" });
  await expect(card).toHaveCount(0);
  await page.getByRole("tab", { name: "Suspensas (1)" }).click();
  await expect(card).toContainText("Suspensa");
  await card.getByRole("button", { name: "Restaurar" }).click();
  const reactivate = page.waitForRequest((req) => req.url().endsWith(`/api/organizations/${organizationId}`) && req.method() === "PUT");
  await page.getByRole("alertdialog").getByRole("button", { name: "Restaurar", exact: true }).click();
  expect((await reactivate).postDataJSON()).toEqual({ status: "active" });
  await expect(card).toHaveCount(0);
  await page.getByRole("tab", { name: "Ativas (1)" }).click();
  await expect(card).toContainText("Activa");
});

async function prepareCustomUser(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await page.getByRole("button", { name: "Novo utilizador", exact: true }).first().click();
  const form = page.locator(".user-create-modal");
  await form.locator('[name="displayName"]').fill("Gestor teste");
  await form.locator('[name="email"]').fill("gestor@example.test");
  await form.locator('[name="role"]').selectOption("manager");
  await form.locator('[name="organizationId"]').selectOption(organizationId);
  await expect(form.getByLabel("Ver viagens e paragens")).toBeChecked();
  await form.locator('[name="password"]').fill("password-12345");
  await form.locator('[name="passwordConfirmation"]').fill("password-12345");
  return form;
}

test("custom permissions are applied after creation without changing playback limits", async ({ page }) => {
  await setup(page, "developer");
  const form = await prepareCustomUser(page);
  await form.getByLabel("Ver mapa e posições").check();
  await expect(form).toContainText("a conta é ativada primeiro com o preset");
  const request = page.waitForRequest((req) => req.url().endsWith("/api/access/users/new-user/permissions") && req.method() === "PUT");
  await form.getByRole("button", { name: "Criar utilizador" }).click();
  expect((await request).postDataJSON()).toEqual({
    preset: null, permissions: ["trips.view", "map.view"], sensitivePermissions: [], playbackMaxDays: 7,
  });
  await expect(form).toHaveCount(0);
});

test("unchanged permissions remain inherited without a per-user update", async ({ page }) => {
  await setup(page, "developer");
  let updated = false;
  await page.route("**/mock-api/api/access/users/new-user/permissions", (route) => {
    updated = true;
    return route.fulfill({ json: {} });
  });
  const form = await prepareCustomUser(page);
  await form.getByRole("button", { name: "Criar utilizador" }).click();
  await expect(form).toHaveCount(0);
  expect(updated).toBe(false);
});

test("partial permission failure leaves a persistent warning and prevents duplicate creation", async ({ page }) => {
  await setup(page, "developer");
  await page.route("**/mock-api/api/access/users/new-user/permissions", (route) =>
    route.fulfill({ status: 503, json: { error: "Permissões indisponíveis" } }));
  const form = await prepareCustomUser(page);
  await form.getByLabel("Ver mapa e posições").check();
  await form.getByRole("button", { name: "Criar utilizador" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "foi criada e está ativa" })).toBeVisible();
  await expect(form.getByRole("button", { name: "Criar utilizador" })).toHaveCount(0);
});
