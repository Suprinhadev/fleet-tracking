import { expect, test, type Page } from "@playwright/test";

const organizationId = "11111111-1111-4111-8111-111111111111";

async function mockSearchDashboard(page: Page) {
  const permissions = [
    "map.view", "vehicles.view", "trips.view", "playback.view", "alerts.view",
    "geofences.view", "users.manage", "groups.view", "audit.view",
  ];
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "search-test-token",
      refresh_token: "search-test-refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "search-test-user",
        aud: "authenticated",
        role: "authenticated",
        email: "search@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "search-test-user", aud: "authenticated", role: "authenticated", email: "search@example.test" },
  }));
  await page.route("**/mock-api/health", (route) => route.fulfill({
    status: 200,
    json: { status: "ok", checks: { traccar: "ok", database: "ok" } },
  }));
  await page.route("**/mock-api/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    let response: unknown = [];
    if (path === "/api/access/me") response = {
      role: "developer",
      displayName: "Teste",
      deviceIds: [101, 102],
      effectivePermissions: permissions,
      planCode: "complete",
      playbackMaxDays: 0,
      accessBlockedReason: null,
    };
    else if (path === "/api/access/me/profile") response = {
      id: "search-test-user",
      userId: "search-test-user",
      email: "search@example.test",
      displayName: "Teste",
      role: "developer",
      organizationId: null,
      organizationName: null,
      contact: null,
      whatsapp: null,
      emailVerificationRequired: false,
    };
    else if (path === "/api/devices") response = [
      { id: 101, name: "Viatura Norte", plate: "AAA 001" },
      { id: 102, name: "Viatura Sul", plate: "BBB 002" },
    ];
    else if (path === "/api/access/users") response = [{
      id: "fleet-user",
      email: "fleet@example.test",
      displayName: "Utilizador da frota",
      role: "viewer",
      disabled: false,
      createdAt: "2026-01-01T00:00:00Z",
      deviceIds: [101],
      organizationId,
    }];
    else if (path === "/api/organizations") response = [{
      id: organizationId,
      parent_id: null,
      name: "Empresa do Norte",
      kind: "owner",
      status: "active",
    }];
    else if (path === "/api/groups") response = [{
      id: "group-1",
      organization_id: organizationId,
      name: "Frota Norte",
      description: "Veículos do norte",
      vehicle_group_members: [{ traccar_device_id: 101 }],
    }];
    else if (path === "/api/reports/trips/batch") {
      const ids = new URL(request.url()).searchParams.getAll("deviceIds");
      response = {
        tripsByDevice: Object.fromEntries(ids.map((id) => [id, [{
          deviceId: Number(id),
          startTime: "2026-03-01T10:00:00Z",
          endTime: "2026-03-01T11:00:00Z",
          distance: 5000,
          duration: 3600000,
          averageSpeed: 4,
          maxSpeed: 7,
        }]])),
        failedDeviceIds: [],
      };
    } else if (path === "/api/notifications/channels") {
      response = { inApp: true, browser: true, email: false, whatsapp: false };
    } else if (path === "/api/audit") {
      response = { entries: [], page: 1, pageSize: 50, total: 0, totalPages: 0 };
    }
    await route.fulfill({ status: 200, json: response });
  });
}

test("global search is hidden on designated tabs and filters the remaining sections", async ({ page }) => {
  await mockSearchDashboard(page);
  await page.goto("/");
  const topSearch = page.locator(".topbar .search-box");
  await expect(topSearch).toHaveCount(0);

  for (const section of ["Mapa", "Alertas", "Geocercas", "Auditoria", "Definições"]) {
    await page.locator(".nav-item").filter({ hasText: section }).click();
    await expect(topSearch).toHaveCount(0);
  }

  await page.locator(".nav-item").filter({ hasText: "Veículos" }).click();
  const vehicleSearch = page.getByRole("textbox", { name: "Pesquisar veículos" });
  await expect(vehicleSearch).toBeVisible();
  await vehicleSearch.fill("Viatura Norte");
  await expect(page.locator(".vehicle-row")).toHaveCount(1);
  await expect(page.locator(".vehicle-row")).toContainText("Viatura Norte");
  await vehicleSearch.fill("inexistente");
  await expect(page.getByText(/Nenhum resultado encontrado para “inexistente”/)).toBeVisible();

  await page.getByRole("tab", { name: "Grupos" }).click();
  await vehicleSearch.fill("Frota Norte");
  await expect(page.locator(".groups-list article")).toHaveCount(1);
  await vehicleSearch.fill("inexistente");
  await expect(page.getByRole("status").filter({ hasText: "Nenhum resultado encontrado para" })).toBeVisible();

  await page.locator(".nav-item").filter({ hasText: "Viagens" }).click();
  const tripSearch = page.getByRole("textbox", { name: "Pesquisar viagens" });
  await expect(tripSearch).toBeVisible();
  await tripSearch.fill("Viatura Norte");
  await expect(page.locator(".trip-item")).toHaveCount(1);
  await tripSearch.fill("inexistente");
  await expect(page.getByRole("status").filter({ hasText: "Nenhum resultado encontrado para" })).toBeVisible();

  await page.locator(".nav-item").filter({ hasText: "Utilizadores" }).click();
  const userSearch = page.getByRole("textbox", { name: "Pesquisar utilizadores" });
  await expect(userSearch).toBeVisible();
  await userSearch.fill("fleet@example.test");
  await expect(page.locator(".user-card")).toHaveCount(1);
  await userSearch.fill("inexistente");
  await expect(page.getByRole("status").filter({ hasText: "Nenhum resultado encontrado para" })).toBeVisible();

  await page.locator(".nav-item").filter({ hasText: "Organizações" }).click();
  const organizationSearch = page.getByRole("textbox", { name: "Pesquisar organizações" });
  await expect(organizationSearch).toBeVisible();
  await organizationSearch.fill("Empresa do Norte");
  await expect(page.locator(".organizations-list article")).toHaveCount(1);
  await organizationSearch.fill("inexistente");
  await expect(page.getByRole("status").filter({ hasText: "Nenhum resultado encontrado para" })).toBeVisible();
});
