import { expect, test, type Page } from "@playwright/test";

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const overview = {
  id: userId,
  displayName: "Maria Teste",
  email: "maria@example.test",
  contact: "123456",
  whatsapp: "789012",
  role: "manager",
  organizationId: "organization-test",
  organizationName: "Frota A",
  disabled: false,
  vehicles: [{ id: 101, name: "Viatura Azul" }],
  vehiclesRestricted: false,
  recentAudit: [{
    id: 1,
    action: "user_updated",
    entity_type: "user",
    entity_id: userId,
    user_id: userId,
    created_at: "2026-01-02T10:30:00Z",
  }],
};

async function mockDashboard(page: Page, role = "owner", permissions = ["users.manage", "map.view"]) {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "overview-test",
        aud: "authenticated",
        role: "authenticated",
        email: "overview@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "overview-test", aud: "authenticated", role: "authenticated", email: "overview@example.test" },
  }));
  await page.route("**/mock-api/api/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/mock-api", "");
    let response: unknown = [];
    if (path === "/api/access/me") {
      response = { role, displayName: "Conta teste", deviceIds: [], effectivePermissions: permissions, planCode: "complete", playbackMaxDays: 0, accessBlockedReason: null };
    } else if (path === "/api/access/users") {
      response = [{
        id: userId, displayName: "Maria Teste", email: "maria@example.test",
        role: "manager", disabled: false, createdAt: "2026-01-01T00:00:00Z", deviceIds: [101],
      }];
    }
    return route.fulfill({ status: 200, json: response });
  });
}

async function openUsers(page: Page, mobile = false) {
  await page.goto("/");
  if (mobile) await page.getByRole("button", { name: "Abrir menu" }).click();
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
}

test("opens overview with profile, vehicles and audit; Escape restores focus", async ({ page }) => {
  await mockDashboard(page);
  let authorization = "";
  await page.route(`**/mock-api/api/access/users/${userId}/overview`, (route) => {
    authorization = route.request().headers().authorization || "";
    return route.fulfill({ status: 200, json: overview });
  });
  await openUsers(page);
  const trigger = page.getByRole("button", { name: "Ver ficha" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Ficha do utilizador" });
  await expect(dialog.getByText("Maria Teste")).toBeVisible();
  await expect(dialog.getByText("maria@example.test")).toBeVisible();
  await expect(dialog.getByText("123456")).toBeVisible();
  await expect(dialog.getByText("789012")).toBeVisible();
  await expect(dialog.getByText("Gestor")).toBeVisible();
  await expect(dialog.getByText("Frota A")).toBeVisible();
  await expect(dialog.getByText("Ativo", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Viatura Azul")).toBeVisible();
  await expect(dialog.getByText("Utilizador atualizado")).toBeVisible();
  await expect(dialog.locator("time")).toHaveText(new Date(overview.recentAudit[0].created_at).toLocaleString("pt-MZ"));
  expect(authorization).toBe("Bearer playwright-access-token");
  await expect(dialog.getByRole("button", { name: "Fechar ficha" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("restricted vehicles and missing values are explicit on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockDashboard(page);
  await page.route(`**/mock-api/api/access/users/${userId}/overview`, (route) =>
    route.fulfill({ status: 200, json: {
      ...overview, contact: "", whatsapp: null, organizationName: null,
      disabled: true, vehicles: [], vehiclesRestricted: true, recentAudit: [],
    } }));
  await openUsers(page, true);
  const trigger = page.getByRole("button", { name: "Ver ficha" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Ficha do utilizador" });
  await expect(dialog.getByText("Não informado")).toHaveCount(3);
  await expect(dialog.getByText("Desativado")).toBeVisible();
  await expect(dialog.getByText("Não tens permissão para ver os veículos atribuídos.")).toBeVisible();
  await expect(dialog.getByText("Sem veículos atribuídos")).toHaveCount(0);
  await expect(dialog.getByText("Sem ações recentes registadas")).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Fechar ficha" }).click();
  await expect(trigger).toBeFocused();
});

test("404 and network failures remain visible and retry succeeds", async ({ page }) => {
  await mockDashboard(page);
  let attempts = 0;
  await page.route(`**/mock-api/api/access/users/${userId}/overview`, (route) => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 404, json: { error: "missing" } });
    if (attempts === 2) return route.abort("failed");
    return route.fulfill({ status: 200, json: { ...overview, vehicles: [], recentAudit: [] } });
  });
  await openUsers(page);
  await page.getByRole("button", { name: "Ver ficha" }).click();
  const dialog = page.getByRole("dialog", { name: "Ficha do utilizador" });
  await expect(dialog.getByRole("alert")).toContainText("Utilizador não encontrado");
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Tentar novamente" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Fechar ficha" })).toBeFocused();
  await dialog.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Falha de comunicação");
  await expect(dialog.getByRole("button", { name: "Fechar ficha" })).toBeFocused();
  await dialog.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(dialog.getByText("Sem veículos atribuídos")).toBeVisible();
  await expect(dialog.getByText("Sem ações recentes registadas")).toBeVisible();
  expect(attempts).toBe(3);
});

test("loading can be closed without reopening on a late response", async ({ page }) => {
  await mockDashboard(page);
  let release = () => {};
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/mock-api/api/access/users/${userId}/overview`, async (route) => {
    await pending;
    await route.fulfill({ status: 200, json: overview });
  });
  await openUsers(page);
  const trigger = page.getByRole("button", { name: "Ver ficha" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Ficha do utilizador" });
  await expect(dialog.getByRole("status")).toHaveText("A carregar ficha…");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  release();
  await trigger.click();
  await expect(dialog.getByText("Maria Teste")).toBeVisible();
});

for (const [status, message] of [
  [401, "Sessão inválida ou expirada"],
  [403, "Não tens permissão"],
  [429, "Demasiadas tentativas"],
  [500, "HTTP 500"],
] as const) {
  test(`HTTP ${status} shows a retryable error`, async ({ page }) => {
    await mockDashboard(page);
    await page.route(`**/mock-api/api/access/users/${userId}/overview`, (route) =>
      route.fulfill({ status, json: { error: "failure" } }));
    await openUsers(page);
    await page.getByRole("button", { name: "Ver ficha" }).click();
    const dialog = page.getByRole("dialog", { name: "Ficha do utilizador" });
    await expect(dialog.getByRole("alert")).toContainText(message);
    await expect(dialog.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
  });
}

for (const [role, permissions] of [
  ["manager", ["users.manage", "map.view"]],
  ["developer", ["map.view"]],
] as const) {
  test(`overview action is hidden for ${role} without the required access`, async ({ page }) => {
    await mockDashboard(page, role, [...permissions]);
    await openUsers(page);
    await expect(page.locator(".user-card")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Ver ficha" })).toHaveCount(0);
  });
}
