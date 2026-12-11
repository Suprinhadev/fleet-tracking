import { expect, test, type Page } from "@playwright/test";

async function mockDashboard(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "settings-test",
        aud: "authenticated",
        role: "authenticated",
        email: "old@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "settings-test", aud: "authenticated", role: "authenticated", email: "old@example.test" },
  }));
  await page.route("**/mock-api/health", (route) => route.fulfill({
    status: 200,
    json: { status: "ok", checks: { traccar: "ok", database: "ok" } },
  }));
  await page.route("**/mock-api/api/**", (route) => {
    const request = route.request();
    if (request.method() !== "GET") throw new Error("Unexpected API write");
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    const response = path === "/api/access/me"
      ? { role: "developer", displayName: "Nome inicial", deviceIds: [], effectivePermissions: [], planCode: null, playbackMaxDays: 0, accessBlockedReason: null }
      : path === "/api/notifications/channels"
        ? { inApp: true, browser: true, email: false, whatsapp: false }
        : [];
    return route.fulfill({ status: 200, json: response });
  });
}

test("settings distinguish notification channels from profile and refresh after editing", async ({ page }) => {
  await mockDashboard(page);
  let profile = {
    id: "settings-test",
    userId: "settings-test",
    displayName: "Nome inicial",
    email: "old@example.test",
    contact: "123",
    whatsapp: null as string | null,
    role: "developer",
    organizationId: null as string | null,
    organizationName: null as string | null,
    emailVerificationRequired: false,
  };
  const methods: string[] = [];
  await page.route("**/mock-api/api/access/me/profile", async (route) => {
    const request = route.request();
    expect(request.headers().authorization).toBe("Bearer playwright-access-token");
    methods.push(request.method());
    if (request.method() === "PUT") {
      expect(request.postDataJSON()).toEqual({ displayName: "Nome novo", email: "new@example.test", whatsapp: "456" });
      profile = { ...profile, displayName: "Nome novo", whatsapp: "456", emailVerificationRequired: true };
    } else {
      expect(request.method()).toBe("GET");
    }
    await route.fulfill({ status: 200, json: profile });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Definições", exact: true }).click();
  const profileSection = page.getByRole("region", { name: "Meu perfil" });
  await expect(page.locator(".topbar .search-box")).toHaveCount(0);
  await expect(profileSection.locator("dd")).toHaveText([
    "Nome inicial", "old@example.test", "123", "Não informado", "Programador", "Sem organização associada",
  ]);
  const emailChannel = page.locator(".platform-setting-card").filter({ has: page.getByRole("heading", { name: "Notificações por email" }) });
  const whatsappChannel = page.locator(".platform-setting-card").filter({ has: page.getByRole("heading", { name: "Notificações por WhatsApp" }) });
  await expect(emailChannel.getByRole("status")).toHaveText("Não configurado");
  await expect(whatsappChannel.getByRole("status")).toHaveText("Não configurado");

  await page.getByRole("button", { name: "Menu de conta: Nome inicial, Programador" }).click();
  await page.getByRole("button", { name: "Editar perfil" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar perfil" });
  await dialog.getByLabel("Nome").fill("Nome novo");
  await dialog.getByLabel("Email").fill("new@example.test");
  await dialog.getByLabel("WhatsApp").fill("456");
  await dialog.getByRole("button", { name: "Guardar perfil" }).click();
  await expect(dialog.getByRole("status")).toContainText("Confirme a alteração de email");
  await dialog.getByRole("button", { name: "Fechar conta" }).click();
  await expect(profileSection.locator("dd")).toHaveText([
    "Nome novo", "old@example.test", "123", "456", "Programador", "Sem organização associada",
  ]);
  await expect(profileSection).toContainText("Alteração de email a aguardar confirmação.");
  await expect(emailChannel.getByRole("status")).toHaveText("Não configurado");
  expect(methods).toEqual(["GET", "GET", "PUT", "GET"]);
});

test("settings report profile errors and retry without inventing missing values on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockDashboard(page);
  let attempts = 0;
  await page.route("**/mock-api/api/access/me/profile", async (route) => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 401, json: { error: "Sessão inválida" } });
    if (attempts === 2) return route.fulfill({ status: 429, json: { error: "limite" } });
    if (attempts === 3) return route.fulfill({ status: 500, json: { error: "falha" } });
    if (attempts === 4) return route.fulfill({ status: 200, json: {} });
    return route.fulfill({
      status: 200,
      json: { id: "settings-test", displayName: "Nome inicial", email: "old@example.test", contact: null, whatsapp: null, emailVerificationRequired: false },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir menu" }).click();
  await page.getByRole("button", { name: "Definições", exact: true }).click();
  await expect(page.locator(".topbar .search-box")).toHaveCount(0);
  const profileSection = page.getByRole("region", { name: "Meu perfil" });
  const refresh = page.getByRole("button", { name: "Atualizar estado" });
  await expect(profileSection.getByRole("alert")).toContainText("Sessão inválida ou expirada");
  await expect(profileSection.locator("dd")).toHaveCount(0);
  await refresh.click();
  await expect(profileSection.getByRole("alert")).toContainText("Demasiadas tentativas");
  await refresh.click();
  await expect(profileSection.getByRole("alert")).toContainText("HTTP 500");
  await refresh.click();
  await expect(profileSection.getByRole("alert")).toContainText("Resposta de perfil inválida");
  await refresh.click();
  await expect(profileSection.locator("dd")).toHaveText([
    "Nome inicial", "old@example.test", "Não informado", "Não informado", "Não informado", "Sem organização associada",
  ]);
});

test("settings reload after a profile update that may have partially failed", async ({ page }) => {
  await mockDashboard(page);
  let contact = "123";
  await page.route("**/mock-api/api/access/me/profile", async (route) => {
    if (route.request().method() === "PUT") {
      contact = "456";
      return route.fulfill({ status: 500, json: { error: "falha" } });
    }
    return route.fulfill({
      status: 200,
      json: { id: "settings-test", displayName: "Nome inicial", email: "old@example.test", contact, whatsapp: null, emailVerificationRequired: false },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Definições", exact: true }).click();
  const profileSection = page.getByRole("region", { name: "Meu perfil" });
  await expect(profileSection.locator("dd")).toHaveText([
    "Nome inicial", "old@example.test", "123", "Não informado", "Não informado", "Sem organização associada",
  ]);
  await page.getByRole("button", { name: "Menu de conta: Nome inicial, Programador" }).click();
  await page.getByRole("button", { name: "Editar perfil" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar perfil" });
  await dialog.getByLabel("Contacto").fill("456");
  await dialog.getByRole("button", { name: "Guardar perfil" }).click();
  await expect(dialog.getByRole("alert")).toContainText("parcialmente aplicada");
  await dialog.getByRole("button", { name: "Fechar conta" }).click();
  await expect(profileSection.locator("dd")).toHaveText([
    "Nome inicial", "old@example.test", "456", "Não informado", "Não informado", "Sem organização associada",
  ]);
});
