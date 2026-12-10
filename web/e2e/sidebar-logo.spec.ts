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
        id: "sidebar-test",
        aud: "authenticated",
        role: "authenticated",
        email: "sidebar@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    json: { id: "sidebar-test", aud: "authenticated", role: "authenticated", email: "sidebar@example.test" },
  }));
  await page.route("**/mock-api/api/**", (route) => route.fulfill({
    status: 200,
    json: new URL(route.request().url()).pathname.endsWith("/api/access/me")
      ? { role: "owner", displayName: "Teste", deviceIds: [], effectivePermissions: ["map.view"], planCode: "complete", playbackMaxDays: 0, accessBlockedReason: null }
      : [],
  }));
}

for (const width of [1440, 375, 320]) {
  test(`sidebar logo layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await mockDashboard(page);
    await page.goto("/");

    const sidebar = page.locator("#fleet-sidebar");
    const header = sidebar.locator(".sidebar-head");
    const logo = header.getByRole("img", { name: "Ai Connect" });
    const topbar = page.locator(".topbar");
    const mobile = width <= 760;
    if (mobile) {
      await expect(sidebar).toBeHidden();
      await page.getByRole("button", { name: "Abrir menu" }).click();
      await expect(sidebar).toBeVisible();
      await expect.poll(async () => (await sidebar.boundingBox())?.x).toBe(0);
    }

    await expect(logo).toBeVisible();
    await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(header.locator(".brand-logo")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(sidebar.getByText("Operação", { exact: true })).toBeVisible();
    await expect(sidebar.getByText("Frota", { exact: true })).toHaveCount(0);
    await expect(sidebar.getByText("Administração", { exact: true })).toHaveCount(0);
    expect(await logo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    const sidebarBox = (await sidebar.boundingBox())!;
    const headerBox = (await header.boundingBox())!;
    const logoBox = (await logo.boundingBox())!;
    const topbarBox = (await topbar.boundingBox())!;
    expect(headerBox.x).toBeCloseTo(sidebarBox.x, 0);
    expect(headerBox.width).toBeCloseTo(sidebarBox.width, 0);
    expect(headerBox.y).toBeCloseTo(topbarBox.y, 0);
    expect(headerBox.height).toBeCloseTo(topbarBox.height, 0);
    expect(logoBox.x).toBeGreaterThanOrEqual(headerBox.x);
    expect(logoBox.x + logoBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);
    expect(logoBox.y).toBeGreaterThanOrEqual(headerBox.y);
    expect(logoBox.y + logoBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);

    if (mobile) {
      const close = sidebar.getByRole("button", { name: "Fechar menu" });
      await expect(close).toBeFocused();
      const closeBox = (await close.boundingBox())!;
      expect(logoBox.x + logoBox.width).toBeLessThanOrEqual(closeBox.x);
      const contrast = await close.evaluate((button) => {
        const style = getComputedStyle(button);
        const luminance = (color: string) => {
          const channels = color.match(/\d+/g)!.slice(0, 3).map(Number).map((value) => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
        };
        const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
        return (values[0] + 0.05) / (values[1] + 0.05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
      await page.keyboard.press("Escape");
      await expect(sidebar).toBeHidden();
      await expect(page.getByRole("button", { name: "Abrir menu" })).toBeFocused();
    } else {
      expect(headerBox.x + headerBox.width).toBeCloseTo(topbarBox.x, 0);
    }
  });
}
