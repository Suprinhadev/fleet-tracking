import { expect, test } from "@playwright/test";

const organizationId = "11111111-1111-4111-8111-111111111111";
const groupId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const vehicles = [
  {
    id: 101,
    name: "Camião Norte",
    plate: "ABC-101",
    organizationId,
    registrationStatus: "active",
  },
  {
    id: 102,
    name: "Carrinha Sul",
    plate: "ABC-102",
    organizationId,
    registrationStatus: "active",
  },
  {
    id: 201,
    name: "Veículo de outra organização",
    plate: "XYZ-201",
    organizationId: "22222222-2222-4222-8222-222222222222",
    registrationStatus: "active",
  },
];

test("creates and edits groups, showing a 409 without losing form values", async ({ page }) => {
  const groups: Array<{
    id: string;
    organization_id: string;
    name: string;
    description: string | null;
    vehicle_group_members: Array<{ traccar_device_id: number }>;
  }> = [];
  let createPayload: { organizationId: string; deviceIds: number[] } | null = null;
  const updatePayloads: Array<{
    name: string;
    description: string | null;
    deviceIds: number[];
  }> = [];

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
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/mock-api", "");
    let status = 200;
    let response: unknown = [];

    if (path === "/api/access/me") {
      response = {
        role: "owner",
        displayName: "Dono de teste",
        deviceIds: vehicles.map((vehicle) => vehicle.id),
        effectivePermissions: [
          "vehicles.view",
          "groups.view",
          "groups.create",
          "groups.edit",
          "groups.manage",
          "users.manage",
        ],
        planCode: "complete",
        playbackMaxDays: 0,
        accessBlockedReason: null,
      };
    } else if (path === "/api/devices") {
      response = vehicles;
    } else if (path === "/api/organizations") {
      response = [{
        id: organizationId,
        parent_id: null,
        name: "Organização Norte",
        kind: "owner",
        status: "active",
      }];
    } else if (path === "/api/groups" && request.method() === "GET") {
      response = groups;
    } else if (path === "/api/groups" && request.method() === "POST") {
      const body = request.postDataJSON() as {
        organizationId: string;
        name: string;
        description?: string;
        deviceIds: number[];
      };
      createPayload = {
        organizationId: body.organizationId,
        deviceIds: body.deviceIds,
      };
      groups.push({
        id: groupId,
        organization_id: body.organizationId,
        name: body.name,
        description: body.description || null,
        vehicle_group_members: body.deviceIds.map((deviceId) => ({
          traccar_device_id: deviceId,
        })),
      });
      response = {
        id: groupId,
        organization_id: body.organizationId,
        name: body.name,
        description: body.description || null,
      };
      status = 201;
    } else if (path === `/api/groups/${groupId}` && request.method() === "PUT") {
      const body = request.postDataJSON() as {
        name: string;
        description: string | null;
        deviceIds: number[];
      };
      updatePayloads.push(body);
      if (updatePayloads.length === 1) {
        status = 409;
        response = { error: "O veículo ABC-102 já pertence a outro grupo." };
      } else {
        const group = groups.find((candidate) => candidate.id === groupId);
        if (group) {
          group.name = body.name;
          group.description = body.description;
          group.vehicle_group_members = body.deviceIds.map((deviceId) => ({
            traccar_device_id: deviceId,
          }));
          response = {
            id: group.id,
            organization_id: group.organization_id,
            name: group.name,
            description: group.description,
          };
        }
      }
    } else if (path === "/api/positions") {
      response = [];
    }

    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Veículos", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Veículos", exact: true }).click();
  await page.getByRole("tab", { name: "Grupos" }).click();

  await page.locator('select[name="groupOrganization"]').selectOption(organizationId);
  await page.getByRole("checkbox", { name: "Selecionar ABC-101" }).check();
  await expect(page.getByRole("checkbox", { name: "Selecionar XYZ-201" })).toHaveCount(0);
  await page.locator('input[name="groupName"]').fill("Base Norte");
  await page.locator('input[name="groupDescription"]').fill("Equipa de operações");
  await page.getByRole("button", { name: "Criar grupo" }).click();

  await expect(page.getByText("Camião Norte")).toBeVisible();
  await expect(page.getByText(/ABC-101/)).toBeVisible();
  expect(createPayload).toEqual({ organizationId, deviceIds: [101] });

  await page.getByRole("button", { name: "Editar grupo Base Norte" }).click();
  await page.getByLabel("Nome do grupo").fill("Base Norte actualizada");
  await page.getByLabel("Descrição do grupo").fill("Descrição revista");
  await page.getByRole("checkbox", { name: "Selecionar ABC-102" }).check();
  await page.getByRole("button", { name: "Guardar alterações" }).click();

  await expect(page.locator(".group-edit-form [role=alert]")).toContainText(
    "Conflito na atribuição de veículos: O veículo ABC-102 já pertence a outro grupo.",
  );
  await expect(page.locator('input[name="groupEditName"]')).toHaveValue("Base Norte actualizada");
  await expect(page.locator('input[name="groupEditDescription"]')).toHaveValue("Descrição revista");
  await expect(page.getByRole("checkbox", { name: "Selecionar ABC-101" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Selecionar ABC-102" })).toBeChecked();

  await page.getByRole("button", { name: "Guardar alterações" }).click();
  await expect(page.getByText("Base Norte actualizada", { exact: true })).toBeVisible();
  await expect(page.getByText("Carrinha Sul")).toBeVisible();
  await expect(page.getByText(/ABC-102/)).toBeVisible();
  expect(updatePayloads).toEqual([
    {
      name: "Base Norte actualizada",
      description: "Descrição revista",
      deviceIds: [101, 102],
    },
    {
      name: "Base Norte actualizada",
      description: "Descrição revista",
      deviceIds: [101, 102],
    },
  ]);
});
