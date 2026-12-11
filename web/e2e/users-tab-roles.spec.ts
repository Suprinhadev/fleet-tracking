import { expect, test } from "@playwright/test";

const users = [
  {
    id: "developer-user",
    displayName: "Programador",
    email: "programador@example.test",
    role: "developer",
    disabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    deviceIds: [],
  },
  {
    id: "owner-user",
    displayName: "Administrador",
    email: "admin@example.test",
    role: "owner",
    disabled: false,
    createdAt: "2026-01-02T00:00:00.000Z",
    deviceIds: [],
  },
  {
    id: "manager-user",
    displayName: "Gestor",
    email: "gestor@example.test",
    role: "manager",
    disabled: false,
    createdAt: "2026-01-03T00:00:00.000Z",
    deviceIds: [101],
  },
  {
    id: "dispatcher-user",
    displayName: "Operador",
    email: "operador@example.test",
    role: "dispatcher",
    disabled: false,
    createdAt: "2026-01-04T00:00:00.000Z",
    deviceIds: [101],
  },
];

test("users tab shows real permission presets and visible role labels", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "developer-user",
        aud: "authenticated",
        role: "authenticated",
        email: "programador@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
  });

  await page.route("**/mock-supabase/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "developer-user",
        aud: "authenticated",
        role: "authenticated",
        email: "programador@example.test",
      }),
    });
  });

  await page.route("**/mock-api/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/mock-api", "");
    let response: unknown = [];
    if (path === "/api/access/me") {
      response = {
        role: "developer",
        displayName: "Programador",
        deviceIds: [101],
        effectivePermissions: ["users.manage", "groups.view"],
        planCode: "complete",
        playbackMaxDays: 0,
        accessBlockedReason: null,
      };
    } else if (path === "/api/access/users") {
      response = users;
    } else if (path === "/api/organizations") {
      response = [];
    } else if (path === "/api/devices") {
      response = [{
        id: 101,
        name: "Veículo de teste",
        plate: "TST-101",
        registrationStatus: "active",
      }];
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Utilizadores", exact: true }).click();

  const metrics = page.locator(".users-metrics");
  await expect(metrics.locator(".metric-card")).toHaveCount(3);
  await expect(metrics.getByText("Papel atual")).toHaveCount(0);
  await expect(metrics.locator(".metric-card").filter({ hasText: "Perfis de permissão" }).locator("strong")).toHaveText("3");
  await expect(metrics.getByText("Perfis disponíveis")).toHaveCount(0);

  const roleLabels = page.locator(".user-role");
  await expect(roleLabels).toHaveText(["Programador", "Admin", "Gestor", "Operador"]);

  const ownerCard = page.locator(".user-card").filter({ hasText: "admin@example.test" });
  await ownerCard.getByRole("button", { name: "Editar" }).click();
  const roleSelect = page.locator(".user-edit-modal select[name=role]");
  await expect(roleSelect.locator('option[value="owner"]')).toHaveText("Admin");
  await expect(roleSelect.locator('option[value="manager"]')).toHaveText("Gestor");
  await expect(roleSelect.locator('option[value="dispatcher"]')).toHaveText("Operador");
});
