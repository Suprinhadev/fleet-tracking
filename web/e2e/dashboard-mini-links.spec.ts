import { expect, test, type Page } from "@playwright/test";

const organizationId = "11111111-1111-4111-8111-111111111111";
const groupId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const vehicles = [
  {
    id: 101,
    name: "Camião Norte",
    plate: null,
    ownerName: null,
    organizationId,
    registrationStatus: "active",
  },
  {
    id: 102,
    name: "Carrinha Sul",
    plate: "ABC-102",
    ownerName: "Operações",
    organizationId,
    registrationStatus: "active",
  },
];

const alerts = [
  {
    event_id: 1,
    device_id: 101,
    type: "overspeed",
    event_time: "2026-12-06T08:00:00.000Z",
    status: "open",
  },
  {
    event_id: 2,
    device_id: 101,
    type: "geofenceEnter",
    event_time: "2026-12-06T08:10:00.000Z",
    status: "open",
  },
  {
    event_id: 3,
    device_id: 102,
    type: "geofenceExit",
    event_time: "2026-12-06T08:20:00.000Z",
    status: "resolved",
  },
  {
    event_id: 4,
    device_id: 102,
    type: "ignitionOn",
    event_time: "2026-12-06T08:30:00.000Z",
    status: "acknowledged",
  },
  {
    event_id: 5,
    device_id: 102,
    type: "overspeed",
    event_time: "2026-12-06T08:40:00.000Z",
    status: "open",
  },
];

async function mockDashboard(page: Page, permissions: string[]) {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "owner-test-user",
        aud: "authenticated",
        role: "authenticated",
        email: "owner@example.test",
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
        id: "owner-test-user",
        aud: "authenticated",
        role: "authenticated",
        email: "owner@example.test",
      }),
    });
  });

  await page.route("**/mock-api/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/mock-api", "");
    let response: unknown = [];
    if (path === "/api/access/me") {
      response = {
        role: "owner",
        displayName: "Dono de teste",
        deviceIds: vehicles.map((vehicle) => vehicle.id),
        effectivePermissions: permissions,
        planCode: "complete",
        playbackMaxDays: 0,
        accessBlockedReason: null,
      };
    } else if (path === "/api/devices") {
      response = vehicles;
    } else if (path === "/api/positions") {
      response = [];
    } else if (path === "/api/groups") {
      response = [{
        id: groupId,
        organization_id: organizationId,
        name: "Base Norte",
        description: null,
        vehicle_group_members: [{ traccar_device_id: 101 }],
      }];
    } else if (path === "/api/alerts") {
      response = alerts;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });
}

const standardPermissions = [
  "map.view",
  "vehicles.view",
  "alerts.view",
  "trips.view",
  "geofences.view",
  "groups.view",
];

test("map heading remains generic and selecting a vehicle without GPS updates its indicator", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto("/?section=map");
  await expect(page.locator(".map-panel .panel-heading h2")).toHaveText("Mapa da frota");
  const vehicle = page.locator(".device-card").filter({ hasText: "Carrinha Sul" });
  await vehicle.locator(".device-card-main").click();
  await expect(vehicle.locator(".device-card-main")).toHaveAttribute("aria-pressed", "true");
  await expect(vehicle.getByText("Selecionado", { exact: true })).toBeVisible();
  await expect(page.getByText("Este veículo ainda não enviou uma posição GPS", { exact: false })).toBeVisible();
});

test("map state links preserve the selected group and filter to its vehicles", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto("/");

  await page.getByLabel("Filtrar visão geral por grupo").selectOption(groupId);
  await page.getByRole("link", {
    name: "Filtrar mapa: Sem estado fiável",
  }).click();

  await expect(page).toHaveURL(
    new RegExp(`section=map&state=offline&group=${groupId}`),
  );
  await expect(page.getByLabel("Filtrar veículos por estado")).toHaveValue("offline");
  await expect(page.getByLabel("Filtrar veículos por grupo")).toHaveValue(groupId);
  await expect(page.locator(".device-list").getByText("Camião Norte")).toBeVisible();
  await expect(page.locator(".device-list").getByText("Carrinha Sul")).toHaveCount(0);
  const offlineKpi = page.locator(".metric-card").filter({
    hasText: "Offline / sem estado fiável",
  });
  await expect(offlineKpi.locator("strong")).toHaveText(
    String(await page.locator(".device-list .device-card").count()),
  );
  await page.goBack();
  await expect(page).toHaveURL("http://127.0.0.1:4173/");
  await expect(page.getByLabel("Filtrar visão geral por grupo")).toHaveValue(groupId);
});

test("loads allowlisted filters from a manually opened URL", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto(`/?section=map&state=offline&group=${groupId}`);

  await expect(page.getByLabel("Filtrar veículos por estado")).toHaveValue("offline");
  await expect(page.getByLabel("Filtrar veículos por grupo")).toHaveValue(groupId);
});

test("incomplete-vehicle mini-link opens the corresponding list filter", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto("/");

  await page.getByRole("button", { name: "Veículos", exact: true }).click();
  await page.getByRole("link", { name: "Ver veículos a completar" }).click();

  await expect(page).toHaveURL(/section=vehicles&incomplete=true/);
  await expect(page.getByText("Camião Norte")).toBeVisible();
  await expect(page.getByText("Carrinha Sul")).toHaveCount(0);
  const incompleteKpi = page.locator(".metric-card").filter({
    hasText: "Cadastro incompleto",
  });
  await expect(incompleteKpi.locator("strong")).toHaveText(
    String(await page.locator(".vehicle-row").count()),
  );
});

test("alert category links filter by status and geofence links keep every status", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto("/");

  await expect(page.locator(".overview-alert-card").first().locator("b")).toHaveText("2");
  const overviewOverspeedCount = Number(
    await page.locator(".overview-alert-card").first().locator("b").textContent(),
  );
  await page.locator(".overview-alert-card").first().getByRole("link").click();
  await expect(page).toHaveURL(/section=alerts&status=open&category=overspeed/);
  await expect(page.locator(".alert-filters select").nth(0)).toHaveValue("open");
  await expect(page.locator(".alert-filters select").nth(1)).toHaveValue("overspeed");
  await expect(page.locator(".alert-list")).toContainText("Excesso de velocidade");
  await expect(page.locator(".alert-list")).not.toContainText("Entrada na geocerca");
  await expect(page.locator(".alert-list .alert-card")).toHaveCount(overviewOverspeedCount);

  await page.goto("/?section=overview");
  await page.getByLabel("Filtrar visão geral por grupo").selectOption(groupId);
  const scopedOverspeedCard = page.locator(".overview-alert-card").first();
  await expect(scopedOverspeedCard.locator("b")).toHaveText("1");
  await scopedOverspeedCard.getByRole("link").click();
  await expect.poll(
    () => new URL(page.url()).searchParams.get("group"),
  ).toBe(groupId);
  expect(new URL(page.url()).searchParams.get("status")).toBe("open");
  expect(new URL(page.url()).searchParams.get("category")).toBe("overspeed");
  await expect(page.locator(".alert-list .alert-card")).toHaveCount(1);
  await expect(page.locator(".alert-filter-scope")).toContainText("Base Norte");

  await page.getByRole("button", { name: "Visão geral", exact: true }).click();
  await page.getByRole("button", { name: "Geocercas", exact: true }).click();
  const geofenceKpi = page.locator(".metric-card").filter({ hasText: "Com alertas" });
  await expect(geofenceKpi.locator("strong")).toHaveText("2");
  const geofenceCount = Number(await geofenceKpi.locator("strong").textContent());
  await page.getByRole("link", { name: "Ver alertas de geocerca" }).click();
  await expect(page).toHaveURL(/section=alerts&category=geofence/);
  expect(new URL(page.url()).searchParams.has("status")).toBe(false);
  await expect(page.locator(".alert-filters select").nth(0)).toHaveValue("all");
  await expect(page.locator(".alert-list")).toContainText("Entrada na geocerca");
  await expect(page.locator(".alert-list")).toContainText("Saída da geocerca");
  await expect(page.locator(".alert-list .alert-card")).toHaveCount(geofenceCount);

  await page.locator(".alert-filters select").nth(0).selectOption("resolved");
  await expect(page.locator(".alert-filters select").nth(0)).toHaveValue("resolved");
  await expect(page.locator(".alert-list")).toContainText("Saída da geocerca");
  await expect(page.locator(".alert-list")).not.toContainText("Entrada na geocerca");
  await expect(page.locator(".alert-list .alert-card")).toHaveCount(1);
});

test("ignores invalid filters in a manually opened alert URL", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto("/?section=alerts&status=invalid&category=invalid");

  await expect(page.locator(".alert-filters select").nth(0)).toHaveValue("all");
  await expect(page.locator(".alert-filters select").nth(1)).toHaveValue("all");
  await expect(page.locator(".alert-list .alert-card")).toHaveCount(alerts.length);
  await expect(
    page.locator(".metric-card").filter({ hasText: "Velocidade / geocerca abertas" }).getByRole("link"),
  ).toHaveCount(0);
});

test("denies alert-section deep links when the role lacks alert permission", async ({ page }) => {
  await mockDashboard(page, ["map.view", "vehicles.view"]);
  await page.goto("/?section=alerts&status=resolved");

  await expect(page.locator(".alert-filters")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Alertas da frota" })).toHaveCount(0);
});

test("today-trip mini-link opens trips with the today period", async ({ page }) => {
  await mockDashboard(page, standardPermissions);
  await page.goto("/");

  await page.getByRole("link", { name: "Ver viagens de hoje" }).click();
  await expect(page).toHaveURL(/section=trips&period=today/);
  await expect(page.locator(".period-tabs button.active")).toHaveText("Hoje");
});
