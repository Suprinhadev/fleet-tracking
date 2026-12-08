import type { RequestHandler } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppUser } from "./auth.js";

type DeviceScopeDependencies = {
  getOwnerOrganizationIds: (organizationId: string) => Promise<string[]>;
  getUserOrganizationIds: (user: AppUser) => Promise<string[]>;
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
  const result = new Set<number>();
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase
      .from("fleet_vehicles")
      .select("traccar_device_id")
      .in("organization_id", organizationIds)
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
    if (!user.organizationId) return [];
    const organizations = await dependencies.getUserOrganizationIds(user);
    return dependencies.getOrganizationDeviceIds(
      organizations,
      user.role === "owner" ? undefined : user.deviceIds,
    );
  };
}

export function createReportDeviceGuard(
  getDeviceScope: (user: AppUser) => Promise<number[] | undefined>,
): RequestHandler {
  return async (req, res, next) => {
    const user = res.locals.appUser as AppUser;
    if (user.role !== "developer" && req.query.deviceId === undefined) {
      return res.status(400).json({ error: "É necessário indicar o veículo" });
    }
    const deviceId = z.coerce.number().int().positive().safeParse(req.query.deviceId);
    if (!deviceId.success) return next();
    try {
      const allowed = await getDeviceScope(user);
      if (allowed && !allowed.includes(deviceId.data)) {
        return res.status(403).json({ error: "Acesso negado ao veículo" });
      }
      return next();
    } catch (error) {
      console.error("Could not verify report device scope:", error);
      return res.status(503).json({ error: "Não foi possível verificar o acesso ao veículo" });
    }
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
    }).safeParse(req.body ?? {});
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
