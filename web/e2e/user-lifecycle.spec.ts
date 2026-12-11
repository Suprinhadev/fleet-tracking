import { expect, test, type Page } from "@playwright/test";

test.setTimeout(90_000);

const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const activeId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const disabledId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const deletedId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const requesterId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const firstRequest = "11111111-1111-4111-8111-111111111111";
const secondRequest = "22222222-2222-4222-8222-222222222222";

type User = {
  id: string;
  displayName: string;
  email: string;
  role: string;
  status: "active" | "disabled" | "deleted";
  disabled: boolean;
  blockedUntil: string | null;
  deletedAt: string | null;
  deletionReason: string | null;
  deletionRequestPending: boolean;
  createdAt: string;
  deviceIds: number[];
};

async function mockDashboard(page: Page, role: "developer" | "owner" | "manager", withRequests = false) {
  const makeUser = (id: string, name: string, status: User["status"], userRole = "viewer"): User => ({
    id, displayName: name, email: `${name.toLowerCase()}@example.test`, role: userRole,
    status, disabled: status !== "active", blockedUntil: null, deletedAt: null,
    deletionReason: null, deletionRequestPending: false,
    createdAt: "2026-01-01T00:00:00Z", deviceIds: [],
  });
  let users = [
    makeUser(actorId, "Sessão", "active", role),
    makeUser(activeId, "Ana", "active"),
    { ...makeUser(disabledId, "Bruno", "disabled"), blockedUntil: "2099-01-01T12:00:00Z" },
    { ...makeUser(deletedId, "Carla", "deleted"), deletedAt: "2026-01-01T12:00:00Z", deletionReason: "Conta encerrada" },
    makeUser(requesterId, "Daniel", "active"),
  ];
  let requests = withRequests ? [
    { id: firstRequest, requested_by: requesterId, target_user_id: activeId, reason: "Sem necessidade", status: "pending" },
    { id: secondRequest, requested_by: requesterId, target_user_id: disabledId, reason: "Conta duplicada", status: "pending" },
  ] : [];
  if (withRequests) users = users.map((user) => ({
    ...user, deletionRequestPending: requests.some((request) => request.target_user_id === user.id),
  }));
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.addInitScript((id) => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token", refresh_token: "playwright-refresh-token",
      token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id, aud: "authenticated", role: "authenticated", email: "actor@example.test",
        app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/api/live")) return originalFetch(input, init);
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
        },
      }), { headers: { "Content-Type": "text/event-stream" } }));
    };
  }, actorId);
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200, json: { id: actorId, aud: "authenticated", role: "authenticated" },
  }));
  await page.route("**/mock-api/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    if (request.method() === "POST") {
      const body = request.postData() ? request.postDataJSON() as Record<string, unknown> : {};
      writes.push({ path, body });
      const lifecycle = path.match(/^\/api\/access\/users\/([^/]+)\/(block|unblock|delete|restore)$/);
      if (lifecycle) {
        const [, id, action] = lifecycle;
        if (action === "delete" && role !== "developer") {
          users = users.map((user) => user.id === id ? { ...user, deletionRequestPending: true } : user);
          return route.fulfill({ status: 202, json: { requestId: firstRequest, status: "pending" } });
        }
        users = users.map((user) => {
          if (user.id !== id) return user;
          if (action === "block") return { ...user, status: "disabled", disabled: true, blockedUntil: body.blockedUntil as string | null };
          if (action === "unblock") return { ...user, status: "active", disabled: false, blockedUntil: null };
          if (action === "delete") return { ...user, status: "deleted", disabled: true, deletedAt: "2026-01-01T12:00:00Z", deletionReason: String(body.reason) };
          return { ...user, status: "active", disabled: false, deletedAt: null, deletionReason: null, blockedUntil: null };
        });
        const updated = users.find((user) => user.id === id);
        return route.fulfill({ status: 200, json: { id, status: updated?.status, blockedUntil: updated?.blockedUntil } });
      }
      const review = path.match(/^\/api\/access\/deletion-requests\/([^/]+)\/(approve|reject)$/);
      if (review) {
        const selected = requests.find((entry) => entry.id === review[1]);
        if (!selected) return route.fulfill({ status: 409, json: { error: "Pedido indisponível" } });
        users = users.map((user) => user.id === selected.target_user_id ? {
          ...user, deletionRequestPending: false,
          ...(review[2] === "approve" ? {
            status: "deleted" as const, disabled: true, deletedAt: "2026-01-01T12:00:00Z", deletionReason: selected.reason,
          } : {}),
        } : user);
        requests = requests.filter((entry) => entry.id !== selected.id);
        return route.fulfill({ status: 200, json: { requestId: selected.id, status: review[2] === "approve" ? "approved" : "rejected" } });
      }
      return route.fulfill({ status: 404, json: { error: "Rota inesperada" } });
    }
    let response: unknown = [];
    if (path === "/api/access/me") response = {
      role, displayName: "Sessão", deviceIds: [], effectivePermissions: ["users.manage", "alerts.view", "vehicles.view"],
      planCode: "complete", playbackMaxDays: 0, accessBlockedReason: null,
    };
    if (path === "/api/access/users") response = users;
    if (path === "/api/access/deletion-requests") {
      if (role !== "developer") return route.fulfill({ status: 403, json: { error: "Acesso negado" } });
      response = requests;
    }
    if (path === "/api/notifications/channels") response = { inApp: true, browser: true, email: false, whatsapp: false };
    return route.fulfill({ status: 200, json: response });
  });
  return writes;
}

async function openUsers(page: Page) {
  await page.goto("/");
  if ((page.viewportSize()?.width || 1000) <= 760) await page.getByRole("button", { name: "Abrir menu" }).click();
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();
  await expect(page.getByRole("tablist", { name: "Estado dos utilizadores" })).toBeVisible();
}

const card = (page: Page, name: string) => page.locator(".user-card").filter({ hasText: name });
const statusTab = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(`^${name} \\(`) });

test("navigates active, disabled and removed users with details", async ({ page }) => {
  await mockDashboard(page, "developer");
  await openUsers(page);
  await expect(card(page, "Ana")).toBeVisible();
  await statusTab(page, "Desativados").click();
  await expect(card(page, "Bruno")).toContainText("Até");
  await statusTab(page, "Removidos").click();
  await expect(card(page, "Carla")).toContainText("Conta encerrada");
  await expect(card(page, "Carla")).toContainText("Eliminado:");
  await expect(statusTab(page, "Ativos")).toContainText("(3)");
});

test("disables temporarily or indefinitely and reactivates", async ({ page }) => {
  const writes = await mockDashboard(page, "developer");
  await openUsers(page);
  await card(page, "Ana").getByRole("button", { name: "Desativar" }).click();
  const dialog = page.getByRole("dialog", { name: "Desativar utilizador" });
  await dialog.getByLabel("Tempo determinado").check();
  await expect(dialog.getByLabel("Data e hora de expiração *")).toHaveAttribute("required", "");
  await dialog.getByRole("button", { name: "Desativar", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Preencha data e hora");
  await dialog.getByLabel("Data e hora de expiração *").fill("2099-01-01T12:00");
  await dialog.getByRole("button", { name: "Desativar", exact: true }).click();
  await statusTab(page, "Desativados").click();
  await expect(card(page, "Ana")).toContainText("Até");
  expect(writes[0].body.blockedUntil).toBe(await page.evaluate(() => new Date("2099-01-01T12:00").toISOString()));
  await card(page, "Ana").getByRole("button", { name: "Reativar" }).click();
  await statusTab(page, "Ativos").click();
  await card(page, "Ana").getByRole("button", { name: "Desativar" }).click();
  await expect(dialog.getByLabel("Tempo indeterminado")).toBeChecked();
  await dialog.getByRole("button", { name: "Desativar", exact: true }).click();
  await statusTab(page, "Desativados").click();
  await expect(card(page, "Ana")).toContainText("Tempo indeterminado");
  expect(writes.map((entry) => entry.path)).toEqual([
    `/api/access/users/${activeId}/block`, `/api/access/users/${activeId}/unblock`, `/api/access/users/${activeId}/block`,
  ]);
  expect(writes[2].body).toEqual({ blockedUntil: null });
});

for (const role of ["owner", "manager"] as const) {
  test(`${role} requests deletion with a required reason and sees the pending state`, async ({ page }) => {
    const writes = await mockDashboard(page, role);
    await openUsers(page);
    await card(page, "Ana").getByRole("button", { name: "Solicitar eliminação" }).click();
    const dialog = page.getByRole("dialog", { name: "Solicitar eliminação" });
    await expect(dialog.getByText("* Campos obrigatórios")).toBeVisible();
    await dialog.getByRole("button", { name: "Solicitar eliminação" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Preencha motivo");
    await dialog.getByLabel("Motivo *").fill("Conta duplicada");
    await dialog.getByRole("button", { name: "Solicitar eliminação" }).click();
    await expect(card(page, "Ana")).toContainText("Pedido de eliminação pendente");
    await expect(card(page, "Ana").getByRole("button", { name: "Solicitar eliminação" })).toBeDisabled();
    expect(writes[0]).toEqual({ path: `/api/access/users/${activeId}/delete`, body: { reason: "Conta duplicada" } });
  });
}

test("developer deletes and restores with required reasons", async ({ page }) => {
  const writes = await mockDashboard(page, "developer");
  await openUsers(page);
  await card(page, "Ana").getByRole("button", { name: "Eliminar", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Eliminar utilizador" });
  await dialog.getByRole("button", { name: "Eliminar", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Preencha motivo");
  await dialog.getByLabel("Motivo *").fill("Conta encerrada");
  await dialog.getByRole("button", { name: "Eliminar", exact: true }).click();
  await statusTab(page, "Removidos").click();
  await expect(card(page, "Ana")).toContainText("Conta encerrada");
  await card(page, "Ana").getByRole("button", { name: "Restaurar" }).click();
  dialog = page.getByRole("dialog", { name: "Restaurar utilizador" });
  await dialog.getByRole("button", { name: "Restaurar" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Preencha motivo");
  await dialog.getByLabel("Motivo *").fill("Conta reaberta");
  await dialog.getByRole("button", { name: "Restaurar" }).click();
  await statusTab(page, "Ativos").click();
  await expect(card(page, "Ana")).toBeVisible();
  expect(writes).toEqual([
    { path: `/api/access/users/${activeId}/delete`, body: { reason: "Conta encerrada" } },
    { path: `/api/access/users/${activeId}/restore`, body: { reason: "Conta reaberta" } },
  ]);
});

test("does not claim a deletion request succeeded when the API response is incompatible", async ({ page }) => {
  await mockDashboard(page, "owner");
  await page.route(`**/api/access/users/${activeId}/delete`, (route) =>
    route.fulfill({ status: 200, json: { id: activeId, status: "deleted" } }));
  await openUsers(page);
  await card(page, "Ana").getByRole("button", { name: "Solicitar eliminação" }).click();
  const dialog = page.getByRole("dialog", { name: "Solicitar eliminação" });
  await dialog.getByLabel("Motivo *").fill("Conta duplicada");
  await dialog.getByRole("button", { name: "Solicitar eliminação" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Resposta inesperada");
  await expect(dialog).toBeVisible();
});

test("developer approves and rejects pending requests from notifications", async ({ page }) => {
  const writes = await mockDashboard(page, "developer", true);
  await openUsers(page);
  const bell = page.getByRole("button", { name: "Abrir notificações" });
  await expect(bell.locator(".notification-count")).toHaveText("2");
  await bell.click();
  const panel = page.getByRole("region", { name: "Notificações" });
  const first = panel.locator(".deletion-request-card").filter({ hasText: "Sem necessidade" });
  await expect(first).toContainText("Daniel");
  await expect(first).toContainText("Ana");
  await first.getByRole("button", { name: "Confirmar eliminação" }).click();
  await expect(bell.locator(".notification-count")).toHaveText("1");
  await panel.locator(".deletion-request-card").filter({ hasText: "Conta duplicada" }).getByRole("button", { name: "Rejeitar" }).click();
  await expect(bell.locator(".notification-count")).toHaveCount(0);
  await statusTab(page, "Removidos").click();
  await expect(card(page, "Ana")).toContainText("Sem necessidade");
  expect(writes.map((entry) => entry.path)).toEqual([
    `/api/access/deletion-requests/${firstRequest}/approve`,
    `/api/access/deletion-requests/${secondRequest}/reject`,
  ]);
});

for (const width of [375, 320]) {
  test(`user lifecycle stays within the ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await mockDashboard(page, "owner");
    await openUsers(page);
    await card(page, "Ana").getByRole("button", { name: "Solicitar eliminação" }).click();
    await expect(page.getByRole("dialog", { name: "Solicitar eliminação" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "Cancelar" }).click();
    await statusTab(page, "Desativados").click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
