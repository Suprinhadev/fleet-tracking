import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type PlanChainRow = {
  organization_id: string;
  organization_status: string;
  plan_id: string | null;
  plan_status: string | null;
  limits: Record<string, unknown> | null;
};

type OrganizationTreeRow = {
  organization_id: string;
};

type VehicleQuotaRow = {
  traccar_device_id: number | string;
  organization_id: string | null;
  customer_organization_id: string | null;
};

type VehicleRow = VehicleQuotaRow & {
  name: string;
  plate: string | null;
  brand: string | null;
  model: string | null;
  year: number | null;
  vehicle_type: string | null;
  imei: string | null;
  owner_name: string | null;
  color: string | null;
  photo_url: string | null;
  updated_at: string;
  chassis: string | null;
  sim_phone: string | null;
  registration_status: string;
  speed_limit_kmh: number | null;
  deleted_at: string | null;
};

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

type QuotaTestDatabase = {
  public: {
    Tables: {
      fleet_vehicles: {
        Row: VehicleRow;
        Insert: Partial<VehicleRow>;
        Update: Partial<VehicleRow>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      get_organization_plan_chain: {
        Args: { target_organization_id: string };
        Returns: PlanChainRow[];
      };
      get_organization_tree: {
        Args: { root_organization_id: string };
        Returns: OrganizationTreeRow[];
      };
      create_fleet_vehicle_with_quota: {
        Args: { vehicle_data: Json; enforce_owner_quota: boolean };
        Returns: VehicleRow[];
      };
      upsert_fleet_vehicle_with_quota: {
        Args: { vehicle_data: Json; enforce_owner_quota: boolean };
        Returns: VehicleRow[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

type QuotaTestClient = SupabaseClient<QuotaTestDatabase>;

const requiredEnvironment = [
  "QUOTA_TEST_SUPABASE_URL",
  "QUOTA_TEST_SERVICE_ROLE_KEY",
  "QUOTA_TEST_CONCURRENCY_ORGANIZATION_ID",
  "QUOTA_TEST_DEVICE_ID_A",
  "QUOTA_TEST_DEVICE_ID_B",
  "QUOTA_TEST_EDIT_ORGANIZATION_ID",
  "QUOTA_TEST_EDIT_DEVICE_ID",
] as const;
const hasTestConfiguration = Boolean(
  process.env.QUOTA_TEST_SUPABASE_URL ||
    process.env.QUOTA_TEST_SERVICE_ROLE_KEY,
);

function requiredValue(name: (typeof requiredEnvironment)[number]): string {
  const value = process.env[name];
  assert.ok(value, `Missing test-only environment variable: ${name}`);
  return value;
}

function createLocalTestClient(): QuotaTestClient {
  const url = requiredValue("QUOTA_TEST_SUPABASE_URL");
  const hostname = new URL(url).hostname;
  assert.ok(
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname),
    "Quota integration tests only allow a loopback Supabase URL",
  );

  return createClient<QuotaTestDatabase>(
    url,
    requiredValue("QUOTA_TEST_SERVICE_ROLE_KEY"),
    {
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );
}

async function getPlanChain(
  client: QuotaTestClient,
  organizationId: string,
): Promise<PlanChainRow[]> {
  const { data, error } = await client.rpc("get_organization_plan_chain", {
    target_organization_id: organizationId,
  });
  if (error) throw new Error(`Plan lookup failed: ${error.message}`);
  return data;
}

async function getOrganizationTree(
  client: QuotaTestClient,
  organizationId: string,
): Promise<OrganizationTreeRow[]> {
  const { data, error } = await client.rpc("get_organization_tree", {
    root_organization_id: organizationId,
  });
  if (error) throw new Error(`Organization tree lookup failed: ${error.message}`);
  return data;
}

async function assertExactlyOneVehicleSlot(
  client: QuotaTestClient,
  organizationId: string,
  excludedDeviceId?: string,
): Promise<void> {
  const chain = await getPlanChain(client, organizationId);
  assert.ok(chain.length > 0, "Test organization must exist and have a plan");

  const { data: vehicles, error: vehiclesError } = await client
    .from("fleet_vehicles")
    .select("traccar_device_id,organization_id,customer_organization_id");
  assert.ifError(vehiclesError);

  let excludedVehicleFound = excludedDeviceId === undefined;
  for (const ancestor of chain) {
    assert.equal(ancestor.organization_status, "active");
    assert.ok(ancestor.plan_id);
    assert.equal(ancestor.plan_status, "active");
    const limit = ancestor.limits?.vehicles;
    if (typeof limit !== "number") {
      throw new Error("Every ancestor needs a numeric vehicle limit");
    }

    const tree = await getOrganizationTree(client, ancestor.organization_id);
    const treeIds = new Set(tree.map((row) => row.organization_id));
    const inScope: VehicleQuotaRow[] = (vehicles ?? []).filter((vehicle) => {
      const belongsToTree =
        (vehicle.organization_id !== null &&
          treeIds.has(vehicle.organization_id)) ||
        (vehicle.customer_organization_id !== null &&
          treeIds.has(vehicle.customer_organization_id));
      if (
        belongsToTree &&
        excludedDeviceId !== undefined &&
        String(vehicle.traccar_device_id) === excludedDeviceId
      ) {
        excludedVehicleFound = true;
      }
      return (
        belongsToTree &&
        (excludedDeviceId === undefined ||
          String(vehicle.traccar_device_id) !== excludedDeviceId)
      );
    });

    assert.equal(
      inScope.length + 1,
      limit,
      `Fixture must have exactly one vehicle slot under ${ancestor.organization_id}`,
    );
  }
  assert.ok(
    excludedVehicleFound,
    "The edited test vehicle must be in the quota organization tree",
  );
}

function vehicleCreatePayload(deviceId: string, organizationId: string) {
  return {
    traccar_device_id: deviceId,
    name: `Atomic quota test ${deviceId}`,
    organization_id: organizationId,
  };
}

test(
  "two parallel vehicle creates consume only the final quota slot",
  { skip: hasTestConfiguration ? false : "Requires a dedicated local Supabase quota fixture" },
  async (t) => {
    const client = createLocalTestClient();
    const organizationId = requiredValue(
      "QUOTA_TEST_CONCURRENCY_ORGANIZATION_ID",
    );
    const deviceIds = [
      requiredValue("QUOTA_TEST_DEVICE_ID_A"),
      requiredValue("QUOTA_TEST_DEVICE_ID_B"),
    ];
    assert.notEqual(deviceIds[0], deviceIds[1]);
    assert.ok(deviceIds.every((id) => /^\d+$/.test(id)));

    const { data: existing, error: existingError } = await client
      .from("fleet_vehicles")
      .select("traccar_device_id")
      .in("traccar_device_id", deviceIds);
    assert.ifError(existingError);
    assert.deepEqual(existing, [], "Test device IDs must be unused");

    await assertExactlyOneVehicleSlot(client, organizationId);
    t.after(async () => {
      const { error } = await client
        .from("fleet_vehicles")
        .delete()
        .in("traccar_device_id", deviceIds);
      assert.ifError(error);
    });

    const results = await Promise.all(
      deviceIds.map((deviceId) =>
        client.rpc("create_fleet_vehicle_with_quota", {
          vehicle_data: vehicleCreatePayload(deviceId, organizationId),
          enforce_owner_quota: true,
        }),
      ),
    );

    const successes = results.filter((result) => result.error === null);
    const failures = results.filter((result) => result.error !== null);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.match(
      failures[0].error?.message ?? "",
      /organization_quota:Limite de vehicles/,
    );
  },
);

test(
  "editing an existing vehicle succeeds when its organization is at quota",
  { skip: hasTestConfiguration ? false : "Requires a dedicated local Supabase quota fixture" },
  async () => {
    const client = createLocalTestClient();
    const organizationId = requiredValue("QUOTA_TEST_EDIT_ORGANIZATION_ID");
    const deviceId = requiredValue("QUOTA_TEST_EDIT_DEVICE_ID");
    assert.ok(/^\d+$/.test(deviceId));

    const { data: vehicle, error: vehicleError } = await client
      .from("fleet_vehicles")
      .select("*")
      .eq("traccar_device_id", deviceId)
      .maybeSingle();
    assert.ifError(vehicleError);
    assert.ok(vehicle, "Edit fixture vehicle must exist");
    assert.equal(vehicle.deleted_at, null, "Edit fixture vehicle must be active");

    await assertExactlyOneVehicleSlot(client, organizationId, deviceId);
    const { error } = await client.rpc("upsert_fleet_vehicle_with_quota", {
      vehicle_data: {
        traccar_device_id: deviceId,
        name: vehicle.name,
        plate: vehicle.plate,
        brand: vehicle.brand,
        model: vehicle.model,
        year: vehicle.year,
        vehicle_type: vehicle.vehicle_type,
        imei: vehicle.imei,
        owner_name: vehicle.owner_name,
        color: vehicle.color,
        photo_url: vehicle.photo_url,
        updated_at: vehicle.updated_at,
        organization_id: vehicle.organization_id,
        customer_organization_id: vehicle.customer_organization_id,
        chassis: vehicle.chassis,
        sim_phone: vehicle.sim_phone,
        registration_status: vehicle.registration_status,
        speed_limit_kmh: vehicle.speed_limit_kmh,
      },
      enforce_owner_quota: true,
    });
    assert.ifError(error);
  },
);
