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
        id: "account-test",
        aud: "authenticated",
        role: "authenticated",
        email: "old@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
      },
    }));
  });
  await page.route("**/mock-supabase/**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ id: "account-test", aud: "authenticated", role: "authenticated", email: "old@example.test" }),
  }));
  await page.route("**/mock-api/api/**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(new URL(route.request().url()).pathname.endsWith("/api/access/me")
      ? { role: "owner", displayName: "Nome inicial", deviceIds: [], effectivePermissions: ["map.view"], planCode: "complete", playbackMaxDays: 0, accessBlockedReason: null }
      : []),
  }));
}

test("edits own profile, sends only changed fields and shows email confirmation", async ({ page }) => {
  await mockDashboard(page);
  const requests: Array<{ method: string; body: unknown; authorization: string | undefined }> = [];
  await page.route("**/mock-api/api/access/me/profile", async (route) => {
    const request = route.request();
    requests.push({
      method: request.method(),
      body: request.method() === "PUT" ? request.postDataJSON() : null,
      authorization: request.headers().authorization,
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(request.method() === "PUT"
        ? { id: "account-test", displayName: "Nome novo", email: "old@example.test", contact: "123", whatsapp: null, emailVerificationRequired: true }
        : { id: "account-test", displayName: "Nome inicial", email: "old@example.test", contact: null, whatsapp: null, emailVerificationRequired: false }),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu de conta: Nome inicial, Admin" }).click();
  await page.getByRole("button", { name: "Editar perfil" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar perfil" });
  await expect(dialog.getByLabel("Email")).toHaveValue("old@example.test");
  await dialog.getByLabel("Nome").fill("Nome novo");
  await dialog.getByLabel("Email").fill("new@example.test");
  await dialog.getByLabel("Contacto").fill("123");
  await dialog.getByRole("button", { name: "Guardar perfil" }).click();
  await expect(dialog.getByRole("status")).toContainText("Confirme a alteração de email");
  await expect(dialog.getByLabel("Email")).toHaveValue("old@example.test");
  await expect(page.getByRole("button", { name: "Menu de conta: Nome novo, Admin" })).toBeVisible();
  await expect(page.locator(".profile-button span")).toHaveText("Admin");
  expect(requests).toEqual([
    { method: "GET", body: null, authorization: "Bearer playwright-access-token" },
    { method: "PUT", body: { displayName: "Nome novo", email: "new@example.test", contact: "123" }, authorization: "Bearer playwright-access-token" },
  ]);
});

test("handles password validation, 401, 429 and session revocation", async ({ page }) => {
  await mockDashboard(page);
  let passwordAttempts = 0;
  const bodies: unknown[] = [];
  await page.route("**/mock-api/api/access/me/password", async (route) => {
    bodies.push(route.request().postDataJSON());
    passwordAttempts += 1;
    if (passwordAttempts === 1) {
      await route.fulfill({ status: 401, json: { error: "Password atual inválida" } });
    } else if (passwordAttempts === 2) {
      await route.fulfill({ status: 429, json: { error: "limite" } });
    } else if (passwordAttempts === 3) {
      await route.fulfill({ status: 500, json: { error: "falha" } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });
  await page.route("**/mock-api/api/access/me/revoke-sessions", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, json: { accessTokensRevokedAt: "2026-01-01T00:00:00Z", currentSessionKept: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu de conta: Nome inicial, Admin" }).click();
  await page.getByRole("button", { name: "Gerir conta" }).click();
  const dialog = page.getByRole("dialog", { name: "Gerir conta" });
  await dialog.getByLabel("Password atual").fill("incorrect");
  await dialog.getByLabel("Nova password", { exact: true }).fill("new-password-123");
  await dialog.getByLabel("Confirmar nova password").fill("different-password");
  await dialog.getByRole("button", { name: "Alterar password" }).click();
  await expect(dialog.getByRole("alert")).toContainText("não coincide");
  expect(bodies).toHaveLength(0);
  await dialog.getByLabel("Confirmar nova password").fill("new-password-123");
  await dialog.getByRole("button", { name: "Alterar password" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Password atual inválida.");
  await dialog.getByRole("button", { name: "Alterar password" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Demasiadas tentativas");
  await dialog.getByRole("button", { name: "Alterar password" }).click();
  await expect(dialog.getByRole("alert")).toContainText('utilize "Terminar outras sessões"');
  await expect(dialog.getByRole("alert")).toContainText("password pode ter sido alterada");
  await dialog.getByRole("button", { name: "Alterar password" }).click();
  await expect(dialog.getByRole("status")).toContainText("Password alterada");
  await expect(dialog.getByLabel("Password atual")).toHaveValue("");
  await dialog.getByRole("button", { name: "Terminar outras sessões" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog.getByRole("status")).toContainText("sessão atual foi mantida");
  expect(bodies).toEqual([
    { currentPassword: "incorrect", newPassword: "new-password-123" },
    { currentPassword: "incorrect", newPassword: "new-password-123" },
    { currentPassword: "incorrect", newPassword: "new-password-123" },
    { currentPassword: "incorrect", newPassword: "new-password-123" },
    { keepCurrent: true },
  ]);
});

test("profile errors remain visible and can be retried on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockDashboard(page);
  let attempts = 0;
  await page.route("**/mock-api/api/access/me/profile", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({ status: 500, json: { error: "falha" } });
      return;
    }
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({ status: 401, json: { error: "Sessão inválida" } });
    } else {
      await route.fulfill({ status: 200, json: { id: "account-test", displayName: "Nome inicial", email: "old@example.test", contact: null, whatsapp: null, emailVerificationRequired: true } });
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu de conta: Nome inicial, Admin" }).click();
  await page.getByRole("button", { name: "Editar perfil" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar perfil" });
  await expect(dialog.getByRole("alert")).toContainText("Sessão inválida ou expirada");
  await dialog.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(dialog.getByText("Existe uma alteração de email a aguardar confirmação.")).toBeVisible();
  await expect(dialog.getByLabel("Nome")).toBeFocused();
  await dialog.getByLabel("Nome").fill("Nome alterado");
  await dialog.getByRole("button", { name: "Guardar perfil" }).click();
  await expect(dialog.getByRole("alert")).toContainText("parcialmente aplicada");
  await expect(dialog.getByLabel("Nome")).toHaveValue("Nome alterado");
  await dialog.getByRole("button", { name: "Fechar conta" }).click();
  await expect(page.getByRole("button", { name: "Menu de conta: Nome inicial, Admin" })).toBeFocused();
});
