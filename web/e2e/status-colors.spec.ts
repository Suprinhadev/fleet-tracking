import { expect, test, type Page } from "@playwright/test";

const devices = [
  { id: 201, name: "Veículo em movimento", plate: "MOV-201", registrationStatus: "active" },
  { id: 202, name: "Veículo parado", plate: "PAR-202", registrationStatus: "active" },
  { id: 203, name: "Veículo ocioso", plate: "OCI-203", registrationStatus: "active" },
  { id: 204, name: "Veículo sem estado", plate: "IND-204", registrationStatus: "active" },
];

function dashboardPositions() {
  const recentFixTime = new Date().toISOString();
  return [
    {
      id: 1,
      deviceId: 201,
      fixTime: recentFixTime,
      latitude: -25.965,
      longitude: 32.583,
      speed: 5,
      course: 45,
      attributes: { ignition: true, motion: true },
    },
    {
      id: 2,
      deviceId: 202,
      fixTime: recentFixTime,
      latitude: -25.966,
      longitude: 32.584,
      speed: 0,
      course: 90,
      attributes: { ignition: false },
    },
    {
      id: 3,
      deviceId: 203,
      fixTime: recentFixTime,
      latitude: -25.967,
      longitude: 32.585,
      speed: 0,
      course: 180,
      attributes: { ignition: true },
    },
    {
      id: 4,
      deviceId: 204,
      fixTime: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      latitude: -25.968,
      longitude: 32.586,
      speed: 0,
      course: 0,
      attributes: { ignition: false },
    },
  ];
}

async function mockDashboard(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "owner-status-test",
        aud: "authenticated",
        role: "authenticated",
        email: "status@example.test",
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
        id: "owner-status-test",
        aud: "authenticated",
        role: "authenticated",
        email: "status@example.test",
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
        deviceIds: devices.map((device) => device.id),
        effectivePermissions: ["map.view", "vehicles.view"],
        planCode: "complete",
        playbackMaxDays: 0,
        accessBlockedReason: null,
      };
    } else if (path === "/api/devices") {
      response = devices;
    } else if (path === "/api/positions") {
      response = dashboardPositions();
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });
}

test("uses accessible status tokens across the overview and map", async ({ page }) => {
  await mockDashboard(page);
  await page.goto("/");

  const statusTokens = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    return {
      moving: styles.getPropertyValue("--status-moving").trim(),
      parked: styles.getPropertyValue("--status-parked").trim(),
      idle: styles.getPropertyValue("--status-idle").trim(),
      unreliable: styles.getPropertyValue("--status-unreliable").trim(),
      brand: styles.getPropertyValue("--red").trim(),
    };
  });
  expect(statusTokens).toEqual({
    moving: "#16a34a",
    parked: "#64748b",
    idle: "#d97706",
    unreliable: "#dc2626",
    brand: "#c81e2b",
  });

  for (const stateClass of [
    "status-moving",
    "status-parked",
    "status-idle",
    "status-unreliable",
  ]) {
    const link = page.locator(`.overview-status-link.${stateClass}`);
    await expect(link).toBeVisible();
    await expect(link.locator("..").locator(".overview-status-dot")).toBeVisible();
    await expect(link.locator("..").locator(".overview-status-icon")).toHaveCount(0);
  }
  await expect(page.locator(".overview-command-stats svg")).toHaveCount(0);
  await expect(page.locator(".overview-command-stats > div")).toHaveCount(4);

  const textContrast = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    const parse = (value: string) => value.match(/\w\w/g)!.map((part) => Number.parseInt(part, 16) / 255);
    const luminance = (hex: string) => {
      const channels = parse(hex.replace("#", "")).map((channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const ratio = (foreground: string, background: string) => {
      const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
      return (values[0] + 0.05) / (values[1] + 0.05);
    };
    return [
      ratio(
        styles.getPropertyValue("--status-moving-text").trim(),
        styles.getPropertyValue("--status-moving-soft").trim(),
      ),
      ratio(
        styles.getPropertyValue("--status-parked-text").trim(),
        styles.getPropertyValue("--status-parked-soft").trim(),
      ),
      ratio(
        styles.getPropertyValue("--status-idle-text").trim(),
        styles.getPropertyValue("--status-idle-soft").trim(),
      ),
      ratio(
        styles.getPropertyValue("--status-unreliable-text").trim(),
        styles.getPropertyValue("--status-unreliable-soft").trim(),
      ),
    ];
  });
  expect(textContrast.every((ratio) => ratio >= 4.5)).toBe(true);

  await page.getByRole("button", { name: "Mapa", exact: true }).click();
  await expect(page.locator(".metric-icon.moving")).toBeVisible();
  await expect(page.locator(".metric-icon.parked")).toBeVisible();
  await expect(page.locator(".metric-icon.idle")).toBeVisible();
  await expect(page.locator(".metric-icon.unreliable")).toBeVisible();
  await expect(page.locator(".device-card.moving .device-state-label svg")).toBeVisible();
  await expect(page.locator(".device-card.parked .device-state-label svg")).toBeVisible();
  await expect(page.locator(".device-card.idle .device-state-label svg")).toBeVisible();
  await expect(page.locator(".device-card.offline .device-state-label svg")).toBeVisible();

  const stateFilter = page.getByLabel("Filtrar veículos por estado");
  await stateFilter.selectOption("idle");
  await expect(page.locator(".state-filter-control.idle svg")).toBeVisible();
  await expect(page.locator(".device-card.idle")).toHaveCount(1);

  await stateFilter.selectOption("all");
  await expect(page.locator(".vehicle-marker-inner.offline")).toHaveCount(1);
  const unreliableMarker = await page.locator(".vehicle-marker-inner.offline").evaluate((element) => {
    const styles = getComputedStyle(element);
    return {
      backgroundColor: styles.backgroundColor,
      borderRadius: styles.borderRadius,
      outlineStyle: styles.outlineStyle,
      outlineColor: styles.outlineColor,
    };
  });
  expect(unreliableMarker).toEqual({
    backgroundColor: "rgb(220, 38, 38)",
    borderRadius: "9px",
    outlineStyle: "dashed",
    outlineColor: "rgb(220, 38, 38)",
  });
  await expect(page.locator(".vehicle-marker-label").filter({ hasText: "Sem estado fiável" })).toBeVisible();
});
