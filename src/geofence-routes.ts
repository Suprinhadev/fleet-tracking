import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppUser } from "./auth.js";
import {
  assignGeofenceToDevices,
  canAccessGeofenceDevices,
} from "./geofences.js";
import type { TraccarClient } from "./traccar/client.js";

type GeofenceCreateDependencies = {
  traccar: Pick<TraccarClient, "post" | "postNoContent" | "delete">;
  getGeofenceDeviceIds: (appUser: AppUser) => Promise<number[] | undefined>;
  resolveOrganizationId: (appUser: AppUser, deviceIds: number[]) => Promise<string | null>;
  recordOwnership: (geofenceId: number, organizationId: string, userId: string) => Promise<void>;
  removeOwnership: (geofenceId: number) => Promise<void>;
  auditAction: (
    action: string,
    entityType: string,
    entityId: string | number | null,
    userId: string,
    details?: Record<string, unknown>,
  ) => Promise<void>;
};

type GeofenceMutationDependencies = {
  traccar: Pick<TraccarClient, "postNoContent" | "delete">;
  getVisibleGeofences: (appUser: AppUser) => Promise<Array<{ id: number }>>;
  getGeofenceDeviceIds: (appUser: AppUser) => Promise<number[] | undefined>;
  auditAction: (
    action: string,
    entityType: string,
    entityId: string | number | null,
    userId: string,
    details?: Record<string, unknown>,
  ) => Promise<void>;
};

type GeofenceDeleteDependencies = Pick<
  GeofenceMutationDependencies,
  "traccar" | "getVisibleGeofences" | "auditAction"
> & { removeOwnership: (geofenceId: number) => Promise<void> };

export function createGeofenceCreateHandler(
  dependencies: GeofenceCreateDependencies,
): RequestHandler {
  return async (req, res): Promise<void> => {
    const body = z
      .object({
        name: z.string().trim().min(2).max(100),
        description: z.string().trim().max(500).optional(),
        area: z.string().trim().min(8).max(10000),
        calendarId: z.coerce.number().int().positive().optional(),
        deviceIds: z.array(z.number().int().positive()).min(1),
      })
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json(body.error.flatten());
      return;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      const deviceIds = [...new Set(body.data.deviceIds)];
      const visibleDeviceIds = await dependencies.getGeofenceDeviceIds(appUser);
      if (!canAccessGeofenceDevices(appUser.role, deviceIds, visibleDeviceIds)) {
        res.status(403).json({ error: "Acesso negado a um ou mais veículos" });
        return;
      }
      const organizationId = await dependencies.resolveOrganizationId(appUser, deviceIds);
      if (!organizationId) {
        res.status(403).json({ error: "Os veículos devem pertencer ao mesmo Admin." });
        return;
      }

      const geofence = await dependencies.traccar.post<
        { id: number } & Record<string, unknown>
      >("/api/geofences", {
        name: body.data.name,
        description: body.data.description || "",
        area: body.data.area,
        calendarId: body.data.calendarId,
        attributes: {},
      });

      try {
        await dependencies.recordOwnership(geofence.id, organizationId, appUser.id);
        await assignGeofenceToDevices(
          deviceIds,
          geofence.id,
          (permission) =>
            dependencies.traccar.postNoContent("/api/permissions", permission),
        );
      } catch (error) {
        console.error("Traccar geofence assignment failed:", error);
        try {
          await dependencies.traccar.delete(`/api/geofences/${geofence.id}`);
          await dependencies.removeOwnership(geofence.id);
        } catch (cleanupError) {
          console.error("Geofence cleanup failed after assignment error:", cleanupError);
          res.status(502).json({
            error: "A geocerca pode ter sido criada sem atribuição. Verifique a lista antes de tentar novamente.",
          });
          return;
        }
        res.status(502).json({
          error: "Não foi possível atribuir a geocerca aos veículos; a criação foi revertida.",
        });
        return;
      }

      await dependencies.auditAction(
        "geofence_created",
        "geofence",
        geofence.id,
        res.locals.authUser.id,
        { name: body.data.name, deviceIds },
      );
      res.status(201).json(geofence);
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  };
}

export function createGeofenceDeviceAssignmentHandler(
  dependencies: GeofenceMutationDependencies,
): RequestHandler {
  return async (req, res): Promise<void> => {
    const geofenceId = z.coerce.number().int().positive().safeParse(req.params.geofenceId);
    const body = z.object({
      deviceIds: z.array(z.number().int().positive()).min(1),
    }).safeParse(req.body);
    if (!geofenceId.success || !body.success) {
      res.status(400).json({ error: "Dados de atribuição inválidos" });
      return;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      if (appUser.role !== "developer") {
        const visibleGeofences = await dependencies.getVisibleGeofences(appUser);
        if (!visibleGeofences.some((geofence) => geofence.id === geofenceId.data)) {
          res.status(403).json({ error: "Acesso negado à geocerca" });
          return;
        }
      }

      const deviceIds = [...new Set(body.data.deviceIds)];
      const visibleDeviceIds = await dependencies.getGeofenceDeviceIds(appUser);
      if (!canAccessGeofenceDevices(appUser.role, deviceIds, visibleDeviceIds)) {
        res.status(403).json({ error: "Acesso negado a um ou mais veículos" });
        return;
      }

      const assignedDeviceIds: number[] = [];
      try {
        await assignGeofenceToDevices(
          deviceIds,
          geofenceId.data,
          async (permission) => {
            await dependencies.traccar.postNoContent("/api/permissions", permission);
            assignedDeviceIds.push(permission.deviceId);
          },
        );
      } catch (error) {
        console.error("Traccar geofence assignment failed:", error);
        if (assignedDeviceIds.length) {
          try {
            await dependencies.traccar.delete(
              "/api/permissions/bulk",
              assignedDeviceIds.map((deviceId) => ({
                deviceId,
                geofenceId: geofenceId.data,
              })),
            );
          } catch (rollbackError) {
            console.error("Geofence assignment rollback failed:", rollbackError);
            res.status(502).json({
              error: "A atribuição falhou e algumas associações podem permanecer. Verifique a geocerca antes de tentar novamente.",
            });
            return;
          }
        }
        res.status(502).json({
          error: "Não foi possível atribuir a geocerca aos veículos; as associações parciais foram revertidas.",
        });
        return;
      }

      await dependencies.auditAction(
        "geofence_devices_assigned",
        "geofence",
        geofenceId.data,
        res.locals.authUser.id,
        { deviceIds },
      );
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  };
}

export function createGeofenceDeleteHandler(
  dependencies: GeofenceDeleteDependencies,
): RequestHandler {
  return async (req, res): Promise<void> => {
    const geofenceId = z.coerce.number().int().positive().safeParse(req.params.geofenceId);
    if (!geofenceId.success) {
      res.status(400).json({ error: "Geocerca inválida" });
      return;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      if (appUser.role !== "developer") {
        const visibleGeofences = await dependencies.getVisibleGeofences(appUser);
        if (!visibleGeofences.some((geofence) => geofence.id === geofenceId.data)) {
          res.status(403).json({ error: "Acesso negado à geocerca" });
          return;
        }
      }

      await dependencies.traccar.delete(`/api/geofences/${geofenceId.data}`);
      try {
        await dependencies.removeOwnership(geofenceId.data);
      } catch (error) {
        console.error("Geofence deleted but ownership cleanup failed:", error);
        res.status(502).json({
          error: "A geocerca foi removida no Traccar, mas a limpeza dos metadados falhou; contacte o suporte.",
          partial: true,
        });
        return;
      }
      await dependencies.auditAction(
        "geofence_deleted",
        "geofence",
        geofenceId.data,
        res.locals.authUser.id,
      );
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  };
}
