import { expect, test, type Page } from "@playwright/test";

const notification = {
  id: 12,
  event_id: 7,
  device_id: 3,
  type: "speed",
  title: "Excesso de velocidade",
  message: "Veículo de teste",
  status: "unread",
  event_time: "2025-01-01T10:00:00Z",
  created_at: "2025-01-01T10:00:00Z",
};

async function mockDashboard(page: Page, options: {
  responses?: Array<number | "network" | "invalid">;
  notifications?: typeof notification[];
  channelsAvailable?: boolean;
  browserPermission?: "default" | "granted" | "denied";
} = {}) {
  const requests: string[] = [];
  let listAttempts = 0;
  await page.addInitScript((permission) => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "notifications-test",
        aud: "authenticated",
        role: "authenticated",
        email: "notifications@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: class {
        static permission = permission;
        static requestPermission() {
          this.permission = "granted";
          return Promise.resolve(this.permission);
        }
      },
    });
  }, options.browserPermission || "default");
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "notifications-test", aud: "authenticated", role: "authenticated", email: "notifications@example.test" },
  }));
  await page.route("**/mock-api/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    if (path === "/api/notifications" && request.method() === "GET") {
      listAttempts += 1;
      const response = options.responses?.[listAttempts - 1] ?? 200;
      if (response === "network") return route.abort("failed");
      if (response === "invalid") return route.fulfill({ status: 200, json: {} });
      return route.fulfill({ status: response, json: response === 200 ? options.notifications ?? [] : { error: "failed" } });
    }
    if (path === "/api/notifications/channels") {
      return options.channelsAvailable === false
        ? route.fulfill({ status: 500, json: { error: "failed" } })
        : route.fulfill({ status: 200, json: { inApp: true, browser: true, email: true, whatsapp: false } });
    }
    if (path === "/api/notifications/12/read") {
      expect(request.method()).toBe("POST");
      expect(request.headers().authorization).toBe("Bearer playwright-access-token");
      requests.push(path);
      return route.fulfill({ status: 200, json: { ok: true } });
    }
    expect(request.method()).toBe("GET");
    const response = path === "/api/access/me"
      ? { role: "owner", displayName: "Dono de teste", deviceIds: [], effectivePermissions: ["alerts.view", "vehicles.view"], planCode: "complete", playbackMaxDays: 0, accessBlockedReason: null }
      : [];
    return route.fulfill({ status: 200, json: response });
  });
  return requests;
}

test("lists and marks a notification as read", async ({ page }) => {
  const requests = await mockDashboard(page, { notifications: [notification] });
  await page.goto("/");
  const bell = page.getByRole("button", { name: "Abrir notificações" });
  await bell.click();
  const panel = page.getByRole("region", { name: "Notificações" });
  const item = panel.getByRole("button", { name: /Excesso de velocidade/ });
  await expect(item).toContainText("Veículo de teste");
  await expect(item).toHaveClass(/unread/);
  await expect(bell.locator("span")).toHaveCount(1);
  await item.click();
  await expect(item).toHaveClass(/read/);
  await expect(item).not.toHaveClass(/unread/);
  await expect(bell.locator("span")).toHaveCount(0);
  expect(requests).toEqual(["/api/notifications/12/read"]);
});

test("distinguishes loading and a genuinely empty list", async ({ page }) => {
  await mockDashboard(page);
  let release: () => void = () => {};
  const responseReady = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/mock-api/api/notifications", async (route) => {
    await responseReady;
    await route.fulfill({ status: 200, json: [] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir notificações" }).click();
  const panel = page.getByRole("region", { name: "Notificações" });
  await expect(panel.getByRole("status")).toHaveText("A carregar notificações…");
  await expect(panel.getByText("Sem notificações.")).toHaveCount(0);
  release();
  await expect(panel.getByText("Sem notificações.")).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("shows HTTP, network and invalid-response errors and retries successfully", async ({ page }) => {
  await mockDashboard(page, {
    responses: [401, 403, 429, 500, "network", "invalid", 200],
    notifications: [notification],
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir notificações" }).click();
  const panel = page.getByRole("region", { name: "Notificações" });
  for (const message of [
    "Sessão inválida ou expirada",
    "Não tens permissão",
    "Demasiadas tentativas",
    "HTTP 500",
    "Falha de comunicação",
    "Resposta de notificações inválida",
  ]) {
    await expect(panel.getByRole("alert")).toContainText(message);
    await expect(panel.getByText("Sem notificações.")).toHaveCount(0);
    await panel.getByRole("button", { name: "Tentar novamente" }).click();
  }
  await expect(panel.getByRole("button", { name: /Excesso de velocidade/ })).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

for (const width of [375, 320]) {
  test(`shows channel states and stays within the ${width}px mobile viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await mockDashboard(page, { browserPermission: "denied" });
    await page.goto("/");
    const bell = page.getByRole("button", { name: "Abrir notificações" });
    await bell.click();
    const panel = page.getByRole("region", { name: "Notificações" });
    await expect(panel).toContainText("App: Ativo");
    await expect(panel).toContainText("Navegador: Bloqueado");
    await expect(panel).toContainText("Email: Webhook configurado");
    await expect(panel).toContainText("WhatsApp: Webhook não configurado");
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await panel.getByRole("button", { name: "Ativar no navegador" }).click();
    await expect(panel).toContainText("Navegador: Permitido");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(bell).toBeFocused();
    await page.getByRole("button", { name: "Abrir menu" }).click();
    await page.locator(".nav-item").filter({ hasText: "Veículos" }).click();
    await bell.click();
    await page.getByRole("textbox", { name: "Pesquisar veículos" }).click();
    await expect(panel).toHaveCount(0);
  });
}

test("does not mistake a failed channel lookup for unconfigured webhooks", async ({ page }) => {
  await mockDashboard(page, { channelsAvailable: false });
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir notificações" }).click();
  const panel = page.getByRole("region", { name: "Notificações" });
  await expect(panel).toContainText("Email: Indisponível");
  await expect(panel).toContainText("WhatsApp: Indisponível");
  await expect(panel.getByText("Sem notificações.")).toBeVisible();
  await expect(panel).not.toContainText("Webhook não configurado");
});
