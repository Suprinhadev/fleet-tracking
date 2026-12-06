import { expect, test, type Locator, type Page } from "@playwright/test";

async function mockDashboard(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "playwright-access-token",
      refresh_token: "playwright-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "owner-toast-test",
        aud: "authenticated",
        role: "authenticated",
        email: "toast@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: class {
        static permission = "default";
        static requestPermission() {
          const mode = localStorage.getItem("notification-mode");
          if (mode === "error") return Promise.reject(new Error("permission failed"));
          return Promise.resolve(mode === "info" ? "denied" : "granted");
        }
      },
    });
  });

  await page.route("**/mock-supabase/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "owner-toast-test",
        aud: "authenticated",
        role: "authenticated",
        email: "toast@example.test",
      }),
    });
  });

  await page.route("**/mock-api/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/mock-api", "");
    const response = path === "/api/access/me"
      ? {
          role: "owner",
          displayName: "Dono de teste",
          deviceIds: [],
          effectivePermissions: ["map.view"],
          planCode: "complete",
          playbackMaxDays: 0,
          accessBlockedReason: null,
        }
      : [];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });
}

async function showToast(page: Page, mode: "success" | "error" | "info"): Promise<Locator> {
  await page.evaluate((value) => localStorage.setItem("notification-mode", value), mode);
  const activate = page.getByRole("button", { name: "Ativar no navegador" });
  if (!(await activate.isVisible())) {
    await page.getByRole("button", { name: "Abrir notificações" }).click();
  }
  await activate.click();
  return page.locator(".action-feedback");
}

async function visualStyle(toast: Locator) {
  return toast.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      position: style.position,
      right: style.right,
      bottom: style.bottom,
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      boxShadow: style.boxShadow,
    };
  });
}

async function contrastRatio(toast: Locator) {
  return toast.evaluate((element) => {
    const style = getComputedStyle(element);
    const channels = (color: string) => color.match(/\d+(\.\d+)?/g)!.slice(0, 3)
      .map(Number)
      .map((channel) => channel / 255);
    const luminance = (color: string) => {
      const [red, green, blue] = channels(color).map((channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const values = [
      luminance(style.color),
      luminance(style.backgroundColor),
    ].sort((left, right) => right - left);
    return (values[0] + 0.05) / (values[1] + 0.05);
  });
}

test("toasts share behavior and structure while using accessible state colors", async ({ page }) => {
  await mockDashboard(page);
  await page.goto("/");

  const success = await showToast(page, "success");
  await expect(success).toHaveClass(/success/);
  await expect(success).toBeVisible();
  const successStyle = await visualStyle(success);
  expect(successStyle.position).toBe("fixed");
  expect(successStyle.right).toBe("24px");
  expect(successStyle.bottom).toBe("24px");
  expect(successStyle.color).toBe("rgb(22, 101, 52)");
  expect(successStyle.backgroundColor).toBe("rgb(240, 253, 244)");
  expect(await contrastRatio(success)).toBeGreaterThanOrEqual(4.5);

  await success.getByRole("button", { name: "Fechar mensagem" }).click();
  await expect(success).toHaveCount(0);

  const error = await showToast(page, "error");
  await expect(error).toHaveClass(/error/);
  await expect(error).toBeVisible();
  const errorStyle = await visualStyle(error);
  expect(errorStyle).toMatchObject({
    position: "fixed",
    right: "24px",
    bottom: "24px",
    color: "rgb(153, 27, 27)",
    backgroundColor: "rgb(254, 242, 242)",
  });
  expect(errorStyle.color).not.toBe("rgb(200, 30, 43)");
  expect(await contrastRatio(error)).toBeGreaterThanOrEqual(4.5);

  await page.getByRole("button", { name: "Visão geral", exact: true }).click();
  await expect(error).toHaveCount(0);

  const info = await showToast(page, "info");
  await expect(info).toHaveClass(/info/);
  await expect(info).toBeVisible();
  const infoStyle = await visualStyle(info);
  expect(infoStyle).toMatchObject({
    position: "fixed",
    right: "24px",
    bottom: "24px",
    color: "rgb(71, 85, 105)",
    backgroundColor: "rgb(248, 250, 252)",
  });
  expect(await contrastRatio(info)).toBeGreaterThanOrEqual(4.5);
  await info.getByRole("button", { name: "Fechar mensagem" }).click();

  const timed = await showToast(page, "success");
  await expect(timed).toBeVisible();
  await page.waitForTimeout(4600);
  await expect(timed).toBeVisible();
  await expect(timed).toHaveCount(0, { timeout: 900 });
});
