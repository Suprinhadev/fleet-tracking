import type { RequestHandler } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppUser } from "./auth.js";

type DeviceScopeDependencies = {
  getOwnerOrganizationIds: (organizationId: string) => Promise<string[]>;
  getOrganizationDeviceIds: (organizationIds: string[], deviceIds?: number[]) => Promise<number[]>;
};

export function getVehicleOrganizationUpdate(input: {
  organizationId?: string;
  customerOrganizationId?: string;
}) {
  return {
    ...(input.organizationId === undefined ? {} : { organization_id: input.organizationId }),
    ...(input.customerOrganizationId === undefined
      ? {}
      : { customer_organization_id: input.customerOrganizationId }),
  };
}

export async function getOrganizationGroupDeviceIds(
  supabase: SupabaseClient,
  organizationIds: string[],
  deviceIds?: number[],
): Promise<number[]> {
  if (!organizationIds.length || (deviceIds && !deviceIds.length)) return [];
  const ids = organizationIds.join(",");
  const result = new Set<number>();
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase
      .from("fleet_vehicles")
      .select("traccar_device_id")
      .or(`organization_id.in.(${ids}),customer_organization_id.in.(${ids})`)
      .is("deleted_at", null);
    if (deviceIds) query = query.in("traccar_device_id", deviceIds);
    const { data, error } = await query
      .order("traccar_device_id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const rows = data || [];
    for (const vehicle of rows) {
      const id = Number(vehicle.traccar_device_id);
      if (Number.isSafeInteger(id) && id > 0) result.add(id);
    }
    if (rows.length < pageSize) break;
  }
  return [...result];
}

export function createDeviceScope(dependencies: DeviceScopeDependencies) {
  return async (user: AppUser): Promise<number[] | undefined> => {
    if (user.role === "developer") return undefined;
    if (user.role !== "owner") return user.deviceIds;
    if (!user.organizationId) return [];
    const organizations = await dependencies.getOwnerOrganizationIds(user.organizationId);
    return dependencies.getOrganizationDeviceIds(organizations);
  };
}

export function createOwnerDeviceGuard(dependencies: DeviceScopeDependencies): RequestHandler {
  return async (req, res, next) => {
    const user = res.locals.appUser as AppUser;
    if (user.role !== "owner") return next();
    const deviceId = z.coerce.number().int().positive().safeParse(req.params.deviceId);
    const organizations = z.object({
      organizationId: z.string().uuid().optional(),
      customerOrganizationId: z.string().uuid().optional(),
    }).safeParse(req.body);
    if (!deviceId.success || !organizations.success) return next();
    try {
      const ownerOrganizations = user.organizationId
        ? await dependencies.getOwnerOrganizationIds(user.organizationId)
        : [];
      const allowedDevices = await dependencies.getOrganizationDeviceIds(
        ownerOrganizations, [deviceId.data],
      );
      if (!allowedDevices.includes(deviceId.data)) {
        return res.status(404).json({ error: "Veículo não encontrado" });
      }
      if ([organizations.data.organizationId, organizations.data.customerOrganizationId]
        .some((id) => id !== undefined && !ownerOrganizations.includes(id))) {
        return res.status(403).json({ error: "Acesso negado à organização" });
      }
      res.locals.ownerOrganizationIds = ownerOrganizations;
      next();
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  };
}
