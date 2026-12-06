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
          return localStorage.getItem("notification-mode") === "error"
            ? Promise.reject(new Error("permission failed"))
            : Promise.resolve("granted");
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

async function showToast(page: Page, mode: "success" | "error"): Promise<Locator> {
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

test("success and error toasts share dismissal behavior and styling", async ({ page }) => {
  await mockDashboard(page);
  await page.goto("/");

  const success = await showToast(page, "success");
  await expect(success).toHaveClass(/success/);
  await expect(success).toBeVisible();
  const successStyle = await visualStyle(success);
  expect(successStyle.position).toBe("fixed");
  expect(successStyle.right).toBe("24px");
  expect(successStyle.bottom).toBe("24px");

  await success.getByRole("button", { name: "Fechar mensagem" }).click();
  await expect(success).toHaveCount(0);

  const error = await showToast(page, "error");
  await expect(error).toHaveClass(/error/);
  await expect(error).toBeVisible();
  expect(await visualStyle(error)).toEqual(successStyle);

  await page.getByRole("button", { name: "Visão geral", exact: true }).click();
  await expect(error).toHaveCount(0);

  const timed = await showToast(page, "success");
  await expect(timed).toBeVisible();
  await page.waitForTimeout(4600);
  await expect(timed).toBeVisible();
  await expect(timed).toHaveCount(0, { timeout: 900 });
});
