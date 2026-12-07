import { expect, test, type Page } from "@playwright/test";

type Alert = {
  event_id: number;
  device_id: number;
  type: string;
  event_time: string;
  status: "open" | "acknowledged" | "resolved";
};

const initialAlerts: Alert[] = [
  { event_id: 1, device_id: 101, type: "overspeed", event_time: "2026-12-06T08:00:00Z", status: "open" },
  { event_id: 2, device_id: 101, type: "geofenceEnter", event_time: "2026-12-06T08:10:00Z", status: "open" },
  { event_id: 3, device_id: 101, type: "ignitionOff", event_time: "2026-12-06T08:20:00Z", status: "acknowledged" },
  { event_id: 4, device_id: 101, type: "alarm", event_time: "2026-12-06T08:30:00Z", status: "open" },
  { event_id: 5, device_id: 101, type: "geofenceExit", event_time: "2026-12-06T08:40:00Z", status: "resolved" },
];

async function mockDashboard(page: Page, options: {
  role?: string;
  permissions?: string[];
  alerts?: Alert[];
} = {}) {
  let alerts = (options.alerts ?? initialAlerts).map((alert) => ({ ...alert }));
  const updates: Array<{ id: number; status: string }> = [];
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "alerts-test",
        aud: "authenticated",
        role: "authenticated",
        email: "alerts@example.test",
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
            const data = (event as CustomEvent).detail;
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
          };
          window.addEventListener("test-live-event", send);
          init?.signal?.addEventListener("abort", () => {
            window.removeEventListener("test-live-event", send);
            controller.close();
          }, { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "alerts-test", aud: "authenticated", role: "authenticated", email: "alerts@example.test" },
  }));
  await page.route("**/mock-api/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    const match = path.match(/^\/api\/alerts\/(\d+)\/ack$/);
    if (match) {
      expect(request.method()).toBe("POST");
      expect(request.headers().authorization).toBe("Bearer playwright-access-token");
      const { status } = request.postDataJSON() as { status: Alert["status"] };
      updates.push({ id: Number(match[1]), status });
      alerts = alerts.map((alert) => alert.event_id === Number(match[1]) ? { ...alert, status } : alert);
      return route.fulfill({ status: 200, json: { ok: true } });
    }
    if (path === "/api/notifications/1/read") {
      expect(request.method()).toBe("POST");
      return route.fulfill({ status: 200, json: { ok: true } });
    }
    expect(request.method()).toBe("GET");
    const response = path === "/api/access/me"
      ? {
          role: options.role ?? "owner",
          displayName: "Utilizador de teste",
          deviceIds: [101],
          effectivePermissions: options.permissions ?? ["map.view", "vehicles.view", "alerts.view", "alerts.acknowledge"],
          planCode: "complete",
          playbackMaxDays: 0,
          accessBlockedReason: null,
        }
      : path === "/api/devices"
        ? [{ id: 101, name: "Veículo de teste", status: "online" }]
        : path === "/api/alerts"
          ? alerts
          : path === "/api/notifications/channels"
            ? { inApp: true, browser: true, email: false, whatsapp: false }
            : [];
    return route.fulfill({ status: 200, json: response });
  });
  return updates;
}

test("lists event types, filters categories and performs both status transitions", async ({ page }) => {
  const updates = await mockDashboard(page);
  await page.goto("/?section=alerts");
  const list = page.locator(".alert-list");
  await expect(list.locator(".alert-card")).toHaveCount(5);
  await expect(list).toContainText("Excesso de velocidade");
  await expect(list).toContainText("Ignição desligada");
  await expect(list).toContainText("Alarme");
  const count = page.locator(".metric-card").filter({ hasText: "Velocidade / geocerca abertas" });
  await expect(count.locator("strong")).toHaveText("2");

  await page.locator(".alert-filters select").nth(0).selectOption("open");
  await page.locator(".alert-filters select").nth(1).selectOption("overspeed");
  await expect(list.locator(".alert-card")).toHaveCount(1);
  const alert = list.locator(".alert-card").first();
  await alert.getByRole("button", { name: "Reconhecer" }).click();
  await expect(list.locator(".alert-card")).toHaveCount(0);
  await page.locator(".alert-filters select").nth(0).selectOption("acknowledged");
  await expect(alert).toContainText("Reconhecido");
  await alert.getByRole("button", { name: "Resolver" }).click();
  await page.locator(".alert-filters select").nth(0).selectOption("resolved");
  await expect(alert).toContainText("Resolvido");
  await expect(alert.getByRole("button", { name: /Reconhecer|Resolver/ })).toHaveCount(0);
  expect(updates).toEqual([{ id: 1, status: "acknowledged" }, { id: 1, status: "resolved" }]);
  await page.locator(".alert-filters select").nth(0).selectOption("all");
  await page.locator(".alert-filters select").nth(1).selectOption("geofence");
  await expect(list.locator(".alert-card")).toHaveCount(2);
  await expect(list).toContainText("Entrada na geocerca");
  await expect(list).toContainText("Saída da geocerca");
});

for (const { role, permission } of [
  { role: "dispatcher", permission: true },
  { role: "viewer", permission: true },
  { role: "manager", permission: false },
]) {
  test(`hides alert actions for ${role} with permission=${permission}`, async ({ page }) => {
    await mockDashboard(page, {
      role,
      permissions: ["map.view", "vehicles.view", "alerts.view", ...(permission ? ["alerts.acknowledge"] : [])],
    });
    await page.goto("/?section=alerts");
    const list = page.locator(".alert-list");
    await expect(list.locator(".alert-card")).toHaveCount(5);
    await expect(list.getByRole("button", { name: /Reconhecer|Resolver/ })).toHaveCount(0);
  });
}

test("allows a manager with acknowledge permission to act", async ({ page }) => {
  await mockDashboard(page, { role: "manager" });
  await page.goto("/?section=alerts");
  const alert = page.locator(".alert-card").filter({ hasText: "Excesso de velocidade" });
  await expect(alert.getByRole("button", { name: "Reconhecer" })).toBeVisible();
  await expect(alert.getByRole("button", { name: "Resolver" })).toBeVisible();
});

test("refreshes both lists after live events without overlapping and retries delayed persistence", async ({ page }) => {
  await mockDashboard(page, { alerts: [] });
  await page.goto("/?section=alerts");
  await expect(page.getByRole("heading", { name: "Sem alertas" })).toBeVisible();
  await page.getByRole("button", { name: "Abrir notificações" }).click();
  const panel = page.getByRole("region", { name: "Notificações" });
  await expect(panel.getByText("Sem notificações.")).toBeVisible();

  let persisted = false;
  let alertCalls = 0;
  let notificationCalls = 0;
  let alertActive = 0;
  let notificationActive = 0;
  let maxAlertActive = 0;
  let maxNotificationActive = 0;
  let release: () => void = () => {};
  const firstRequestsHeld = new Promise<void>((resolve) => { release = resolve; });
  const liveAlert: Alert = {
    event_id: 100, device_id: 101, type: "overspeed", event_time: "2026-12-06T10:00:00Z", status: "open",
  };
  const liveNotification = {
    id: 100, event_id: 100, device_id: 101, type: "overspeed",
    title: "Novo alerta live", message: "Veículo de teste", status: "unread",
    event_time: liveAlert.event_time, created_at: liveAlert.event_time,
  };
  await page.route("**/mock-api/api/alerts", async (route) => {
    alertCalls += 1;
    alertActive += 1;
    maxAlertActive = Math.max(maxAlertActive, alertActive);
    if (alertCalls === 1) await firstRequestsHeld;
    await route.fulfill({ status: 200, json: persisted ? [liveAlert] : [] });
    alertActive -= 1;
  });
  await page.route("**/mock-api/api/notifications", async (route) => {
    notificationCalls += 1;
    notificationActive += 1;
    maxNotificationActive = Math.max(maxNotificationActive, notificationActive);
    if (notificationCalls === 1) await firstRequestsHeld;
    await route.fulfill({ status: 200, json: persisted ? [liveNotification] : [] });
    notificationActive -= 1;
  });
  const sendEvent = () => page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-live-event", { detail: { events: [{ id: 100, deviceId: 101, type: "overspeed" }] } }));
  });
  await sendEvent();
  await expect.poll(() => alertCalls).toBe(1);
  await expect.poll(() => notificationCalls).toBe(1);
  await sendEvent();
  await page.waitForTimeout(500);
  expect(alertCalls).toBe(1);
  expect(notificationCalls).toBe(1);
  release();
  await expect.poll(() => alertCalls).toBeGreaterThanOrEqual(2);
  await expect.poll(() => notificationCalls).toBeGreaterThanOrEqual(2);
  persisted = true;
  await expect(page.locator(".alert-list")).toContainText("Excesso de velocidade");
  await expect(panel).toContainText("Novo alerta live");
  expect(maxAlertActive).toBe(1);
  expect(maxNotificationActive).toBe(1);
});

test("does not overwrite a successful acknowledgement with an older live refresh", async ({ page }) => {
  await mockDashboard(page);
  await page.goto("/?section=alerts");
  const alert = page.locator(".alert-card").filter({ hasText: "Excesso de velocidade" });
  await expect(alert).toContainText("Aberto");
  let calls = 0;
  let release: () => void = () => {};
  const firstRequestHeld = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/mock-api/api/alerts", async (route) => {
    calls += 1;
    if (calls === 1) {
      await firstRequestHeld;
      return route.fulfill({ status: 200, json: initialAlerts });
    }
    return route.fulfill({
      status: 200,
      json: initialAlerts.map((item) => item.event_id === 1 ? { ...item, status: "acknowledged" } : item),
    });
  });
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-live-event", { detail: { events: [{ id: 1, deviceId: 101, type: "overspeed" }] } }));
  });
  await expect.poll(() => calls).toBe(1);
  await alert.getByRole("button", { name: "Reconhecer" }).click();
  await expect(alert).toContainText("Reconhecido");
  release();
  await expect.poll(() => calls).toBeGreaterThanOrEqual(2);
  await expect(alert).toContainText("Reconhecido");
});

test("does not overwrite a notification marked read with an older live refresh", async ({ page }) => {
  await mockDashboard(page);
  let calls = 0;
  let release: () => void = () => {};
  const firstRefreshHeld = new Promise<void>((resolve) => { release = resolve; });
  const notification = {
    id: 1, event_id: 1, device_id: 101, type: "overspeed", title: "Notificação de teste",
    message: "Veículo de teste", status: "unread", event_time: "2026-12-06T08:00:00Z", created_at: "2026-12-06T08:00:00Z",
  };
  await page.route("**/mock-api/api/notifications", async (route) => {
    calls += 1;
    if (calls === 2) await firstRefreshHeld;
    return route.fulfill({ status: 200, json: [{ ...notification, status: calls > 2 ? "read" : "unread" }] });
  });
  await page.goto("/?section=alerts");
  await page.getByRole("button", { name: "Abrir notificações" }).click();
  const item = page.getByRole("button", { name: /Notificação de teste/ });
  await expect(item).toHaveClass(/unread/);
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-live-event", { detail: { events: [{ id: 1, deviceId: 101, type: "overspeed" }] } }));
  });
  await expect.poll(() => calls).toBe(2);
  await item.click();
  await expect(item).not.toHaveClass(/unread/);
  release();
  await expect.poll(() => calls).toBeGreaterThanOrEqual(3);
  await expect(item).toHaveClass(/read/);
  await expect(item).not.toHaveClass(/unread/);
});

test("warns when a live event cannot be confirmed after retries", async ({ page }) => {
  await mockDashboard(page, { alerts: [] });
  await page.goto("/?section=alerts");
  await expect(page.getByRole("heading", { name: "Sem alertas" })).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-live-event", { detail: { events: [{ id: 999, deviceId: 101, type: "overspeed" }] } }));
  });
  await expect(page.locator(".action-feedback")).toContainText(
    "Não foi possível confirmar os eventos recentes.",
    { timeout: 15_000 },
  );
});

for (const width of [375, 320]) {
  test(`alert cards and actions remain within a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await mockDashboard(page, {
      alerts: [...initialAlerts, {
        event_id: 6, device_id: 101, type: "unknownEventWithAnExceptionallyLongUnbrokenName",
        event_time: "2026-12-06T09:00:00Z", status: "open",
      }],
    });
    await page.goto("/?section=alerts");
    const cards = page.locator(".alert-card");
    await expect(cards).toHaveCount(6);
    for (const element of await page.locator(".alert-card, .alert-actions button").all()) {
      const box = await element.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
