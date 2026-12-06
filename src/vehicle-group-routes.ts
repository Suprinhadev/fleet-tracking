import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppUser } from "./auth.js";

export type VehicleGroupMember = {
  traccar_device_id: number;
  group_id?: string;
};

export type VehicleGroupRecord = {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  updated_at?: string;
  vehicle_group_members?: VehicleGroupMember[];
  [key: string]: unknown;
};

type VehicleGroupStore = {
  list: (
    organizationIds: string[] | null,
    organizationId?: string,
  ) => Promise<VehicleGroupRecord[]>;
  get: (groupId: string) => Promise<VehicleGroupRecord | null>;
  findMembers: (deviceIds: number[]) => Promise<VehicleGroupMember[]>;
  create: (input: {
    organization_id: string;
    name: string;
    description: string | null;
  }) => Promise<VehicleGroupRecord>;
  addMembers: (
    groupId: string,
    organizationId: string,
    deviceIds: number[],
  ) => Promise<void>;
  removeMembers: (groupId: string, deviceIds: number[]) => Promise<void>;
  delete: (groupId: string) => Promise<void>;
  update: (
    groupId: string,
    values: Record<string, unknown>,
  ) => Promise<VehicleGroupRecord | null>;
};

type VehicleGroupDependencies = {
  store: VehicleGroupStore;
  getOrganizationScope: (appUser: AppUser) => Promise<string[] | null>;
  getOrganizationTree: (organizationId: string) => Promise<string[]>;
  getOrganizationDeviceIds: (
    organizationIds: string[],
    deviceIds: number[],
  ) => Promise<number[]>;
  getAccessibleDeviceIds: (
    appUser: AppUser,
    organizationIds: string[] | null,
    deviceIds: number[],
  ) => Promise<number[]>;
  auditAction: (
    action: string,
    entityType: string,
    entityId: string | number | null,
    userId: string,
    details?: Record<string, unknown>,
    organizationId?: string | null,
  ) => Promise<void>;
};

function uniqueDeviceIds(deviceIds: number[]): number[] {
  return [...new Set(deviceIds)];
}

function groupMemberIds(group: VehicleGroupRecord): number[] {
  return uniqueDeviceIds((group.vehicle_group_members || [])
    .map((member) => Number(member.traccar_device_id))
    .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0));
}

function findConflictingDeviceIds(
  deviceIds: number[],
  members: VehicleGroupMember[],
  currentGroupId?: string,
): number[] {
  const requested = new Set(deviceIds);
  return uniqueDeviceIds(members
    .filter((member) =>
      requested.has(Number(member.traccar_device_id)) &&
      (currentGroupId === undefined || member.group_id !== currentGroupId),
    )
    .map((member) => Number(member.traccar_device_id)));
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : null;
}

function conflictResponse(deviceIds: number[]) {
  const uniqueIds = uniqueDeviceIds(deviceIds);
  return {
    error: uniqueIds.length
      ? `O(s) veículo(s) ${uniqueIds.join(", ")} já pertence(m) a outro grupo.`
      : "Um ou mais veículos já pertencem a outro grupo.",
  };
}

function isRestrictedRole(role: AppUser["role"]): boolean {
  return role === "manager" || role === "dispatcher";
}

export function createVehicleGroupHandlers(
  dependencies: VehicleGroupDependencies,
) {
  const getVisibleMembers = async (
    appUser: AppUser,
    organizationIds: string[] | null,
    group: VehicleGroupRecord,
  ): Promise<VehicleGroupMember[]> => {
    const members = group.vehicle_group_members || [];
    if (appUser.role === "developer") return members;

    const deviceIds = groupMemberIds(group);
    const visibleDeviceIds = new Set(
      await dependencies.getAccessibleDeviceIds(
        appUser,
        organizationIds,
        deviceIds,
      ),
    );
    return members.filter((member) =>
      visibleDeviceIds.has(Number(member.traccar_device_id)),
    );
  };

  const validateTargetOrganization = async (
    appUser: AppUser,
    organizationId: string,
  ): Promise<{ organizationIds?: string[]; status?: number; error?: string }> => {
    const organizationScope = await dependencies.getOrganizationScope(appUser);
    if (organizationScope && !organizationScope.includes(organizationId)) {
      return { status: 403, error: "Acesso negado à organização" };
    }

    const organizationIds = await dependencies.getOrganizationTree(organizationId);
    if (!organizationIds.includes(organizationId)) {
      return { status: 404, error: "Organização não encontrada" };
    }
    return { organizationIds };
  };

  const validateDeviceIds = async (
    appUser: AppUser,
    organizationIds: string[],
    deviceIds: number[],
  ): Promise<number[] | null> => {
    if (!deviceIds.length) return [];

    const organizationDeviceIds = new Set(
      await dependencies.getOrganizationDeviceIds(organizationIds, deviceIds),
    );
    if (deviceIds.some((deviceId) => !organizationDeviceIds.has(deviceId))) {
      return null;
    }

    const accessibleDeviceIds = new Set(
      await dependencies.getAccessibleDeviceIds(
        appUser,
        organizationIds,
        deviceIds,
      ),
    );
    if (deviceIds.some((deviceId) => !accessibleDeviceIds.has(deviceId))) {
      return null;
    }
    return deviceIds;
  };

  const respondWithFailure = (
    res: Parameters<RequestHandler>[1],
    operation: string,
    error: unknown,
  ): void => {
    console.error(`Vehicle group ${operation} failed:`, error);
    res.status(500).json({ error: "Não foi possível concluir a operação do grupo." });
  };

  const list: RequestHandler = async (req, res): Promise<void> => {
    const organizationQuery = req.query.organizationId;
    let requestedOrganizationId: string | undefined;
    if (organizationQuery !== undefined) {
      const parsed = z.string().uuid().safeParse(organizationQuery);
      if (!parsed.success) {
        res.status(400).json({ error: "Organização inválida" });
        return;
      }
      requestedOrganizationId = parsed.data;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      const organizationIds = await dependencies.getOrganizationScope(appUser);
      if (
        requestedOrganizationId &&
        organizationIds &&
        !organizationIds.includes(requestedOrganizationId)
      ) {
        res.status(403).json({ error: "Acesso negado à organização" });
        return;
      }
      if (organizationIds?.length === 0) {
        res.json([]);
        return;
      }

      const groups = await dependencies.store.list(
        organizationIds,
        requestedOrganizationId,
      );
      if (appUser.role === "developer") {
        res.json(groups);
        return;
      }

      const allDeviceIds = uniqueDeviceIds(groups.flatMap(groupMemberIds));
      const visibleDeviceIds = new Set(
        await dependencies.getAccessibleDeviceIds(
          appUser,
          organizationIds,
          allDeviceIds,
        ),
      );
      const visibleGroups = groups
        .map((group) => ({
          ...group,
          vehicle_group_members: (group.vehicle_group_members || []).filter(
            (member) => visibleDeviceIds.has(Number(member.traccar_device_id)),
          ),
        }))
        .filter((group) =>
          !isRestrictedRole(appUser.role) ||
          group.vehicle_group_members.length > 0,
        );
      res.json(visibleGroups);
    } catch (error) {
      respondWithFailure(res, "list", error);
    }
  };

  const get: RequestHandler = async (req, res): Promise<void> => {
    const groupId = z.string().uuid().safeParse(req.params.groupId);
    if (!groupId.success) {
      res.status(400).json({ error: "Grupo inválido" });
      return;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      const group = await dependencies.store.get(groupId.data);
      if (!group) {
        res.status(404).json({ error: "Grupo não encontrado" });
        return;
      }

      const organizationIds = await dependencies.getOrganizationScope(appUser);
      if (
        organizationIds &&
        !organizationIds.includes(group.organization_id)
      ) {
        res.status(403).json({ error: "Acesso negado ao grupo" });
        return;
      }

      const visibleMembers = await getVisibleMembers(
        appUser,
        organizationIds,
        group,
      );
      if (isRestrictedRole(appUser.role) && visibleMembers.length === 0) {
        res.status(403).json({ error: "Acesso negado aos veículos do grupo" });
        return;
      }
      res.json({ ...group, vehicle_group_members: visibleMembers });
    } catch (error) {
      respondWithFailure(res, "get", error);
    }
  };

  const create: RequestHandler = async (req, res): Promise<void> => {
    const body = z.object({
      organizationId: z.string().uuid(),
      name: z.string().trim().min(2).max(100),
      description: z.string().trim().max(500).optional(),
      deviceIds: z.array(z.number().int().positive()).default([]),
    }).safeParse(req.body);
    if (!body.success) {
      res.status(400).json(body.error.flatten());
      return;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      const target = await validateTargetOrganization(
        appUser,
        body.data.organizationId,
      );
      if (!target.organizationIds) {
        res.status(target.status || 403).json({ error: target.error });
        return;
      }

      const deviceIds = uniqueDeviceIds(body.data.deviceIds);
      const allowedDeviceIds = await validateDeviceIds(
        appUser,
        target.organizationIds,
        deviceIds,
      );
      if (!allowedDeviceIds) {
        res.status(403).json({
          error: "Um ou mais veículos não pertencem ao âmbito autorizado da organização.",
        });
        return;
      }

      if (deviceIds.length) {
        const existingMembers = await dependencies.store.findMembers(deviceIds);
        const conflicts = findConflictingDeviceIds(deviceIds, existingMembers);
        if (conflicts.length) {
          res.status(409).json(conflictResponse(conflicts));
          return;
        }
      }

      let group: VehicleGroupRecord;
      try {
        group = await dependencies.store.create({
          organization_id: body.data.organizationId,
          name: body.data.name,
          description: body.data.description || null,
        });
      } catch (error) {
        if (errorCode(error) === "23505") {
          res.status(409).json({
            error: "Já existe um grupo com este nome nesta organização.",
          });
          return;
        }
        throw error;
      }

      if (deviceIds.length) {
        try {
          await dependencies.store.addMembers(
            group.id,
            group.organization_id,
            deviceIds,
          );
        } catch (error) {
          if (errorCode(error) !== "23505") throw error;

          let cleanupSucceeded = true;
          try {
            await dependencies.store.delete(group.id);
          } catch (cleanupError) {
            cleanupSucceeded = false;
            console.error("Vehicle group cleanup failed after membership conflict:", cleanupError);
          }
          if (!cleanupSucceeded) {
            res.status(500).json({
              error: "O veículo já pertence a outro grupo, mas a limpeza do novo grupo falhou.",
            });
            return;
          }

          const currentMembers = await dependencies.store.findMembers(deviceIds);
          const conflicts = findConflictingDeviceIds(deviceIds, currentMembers);
          res.status(409).json(conflictResponse(conflicts));
          return;
        }
      }

      await dependencies.auditAction(
        "vehicle_group_created",
        "group",
        group.id,
        res.locals.authUser.id,
        {
          organizationId: group.organization_id,
          name: group.name,
          description: group.description,
          deviceIds,
        },
        group.organization_id,
      );
      res.status(201).json(group);
    } catch (error) {
      respondWithFailure(res, "create", error);
    }
  };

  const updateGroup = async (
    req: Parameters<RequestHandler>[0],
    res: Parameters<RequestHandler>[1],
    membersOnly: boolean,
  ): Promise<void> => {
    const groupId = z.string().uuid().safeParse(req.params.groupId);
    const body = membersOnly
      ? z.object({
          deviceIds: z.array(z.number().int().positive()).default([]),
        }).safeParse(req.body)
      : z.object({
          name: z.string().trim().min(2).max(100).optional(),
          description: z.string().trim().max(500).nullable().optional(),
          deviceIds: z.array(z.number().int().positive()).optional(),
        }).safeParse(req.body);
    if (!groupId.success || !body.success) {
      res.status(400).json({
        error: membersOnly ? "Dados de atribuição inválidos" : "Dados do grupo inválidos",
      });
      return;
    }

    const bodyData = body.data as {
      name?: string;
      description?: string | null;
      deviceIds?: number[];
    };
    const hasMetadataChanges =
      !membersOnly &&
      (bodyData.name !== undefined || bodyData.description !== undefined);
    const hasDeviceIds = bodyData.deviceIds !== undefined;
    if (!hasMetadataChanges && !hasDeviceIds) {
      res.status(400).json({ error: "Indique os dados do grupo a actualizar" });
      return;
    }

    try {
      const appUser = res.locals.appUser as AppUser;
      const group = await dependencies.store.get(groupId.data);
      if (!group) {
        res.status(404).json({ error: "Grupo não encontrado" });
        return;
      }

      const organizationScope = await dependencies.getOrganizationScope(appUser);
      if (
        organizationScope &&
        !organizationScope.includes(group.organization_id)
      ) {
        res.status(403).json({ error: "Acesso negado ao grupo" });
        return;
      }

      const organizationIds = await dependencies.getOrganizationTree(
        group.organization_id,
      );
      if (!organizationIds.includes(group.organization_id)) {
        res.status(404).json({ error: "Organização do grupo não encontrada" });
        return;
      }

      const previousDeviceIds = groupMemberIds(group);
      const deviceIds = hasDeviceIds
        ? uniqueDeviceIds(bodyData.deviceIds || [])
        : previousDeviceIds;
      const addedDeviceIds = deviceIds.filter(
        (deviceId) => !previousDeviceIds.includes(deviceId),
      );
      const removedDeviceIds = previousDeviceIds.filter(
        (deviceId) => !deviceIds.includes(deviceId),
      );

      if (hasDeviceIds) {
        const allowedDeviceIds = await validateDeviceIds(
          appUser,
          organizationIds,
          deviceIds,
        );
        if (!allowedDeviceIds) {
          res.status(403).json({
            error: "Um ou mais veículos não pertencem ao âmbito autorizado da organização.",
          });
          return;
        }

        if (deviceIds.length) {
          const existingMembers = await dependencies.store.findMembers(deviceIds);
          const conflicts = findConflictingDeviceIds(
            deviceIds,
            existingMembers,
            group.id,
          );
          if (conflicts.length) {
            res.status(409).json(conflictResponse(conflicts));
            return;
          }
        }
      }

      if (addedDeviceIds.length) {
        try {
          await dependencies.store.addMembers(
            group.id,
            group.organization_id,
            addedDeviceIds,
          );
        } catch (error) {
          if (errorCode(error) === "23505") {
            const currentMembers = await dependencies.store.findMembers(addedDeviceIds);
            res.status(409).json(conflictResponse(
              findConflictingDeviceIds(addedDeviceIds, currentMembers, group.id),
            ));
            return;
          }
          throw error;
        }
      }

      let updatedGroup = group;
      if (hasMetadataChanges) {
        const update: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };
        if (bodyData.name !== undefined) update.name = bodyData.name;
        if (bodyData.description !== undefined) {
          update.description = bodyData.description;
        }

        try {
          const result = await dependencies.store.update(group.id, update);
          if (!result) throw new Error("Grupo não encontrado durante a actualização");
          updatedGroup = result;
        } catch (error) {
          if (addedDeviceIds.length) {
            try {
              await dependencies.store.removeMembers(group.id, addedDeviceIds);
            } catch (cleanupError) {
              console.error("Vehicle group membership rollback failed:", cleanupError);
              res.status(500).json({
                error: "A edição falhou e não foi possível reverter os novos veículos do grupo.",
              });
              return;
            }
          }
          if (errorCode(error) === "23505") {
            res.status(409).json({
              error: "Já existe um grupo com este nome nesta organização.",
            });
            return;
          }
          throw error;
        }
      }

      if (removedDeviceIds.length) {
        try {
          await dependencies.store.removeMembers(group.id, removedDeviceIds);
        } catch (error) {
          let rollbackSucceeded = true;
          if (hasMetadataChanges) {
            try {
              await dependencies.store.update(group.id, {
                name: group.name,
                description: group.description,
                updated_at: group.updated_at,
              });
            } catch (rollbackError) {
              rollbackSucceeded = false;
              console.error("Vehicle group metadata rollback failed:", rollbackError);
            }
          }
          if (addedDeviceIds.length) {
            try {
              await dependencies.store.removeMembers(group.id, addedDeviceIds);
            } catch (rollbackError) {
              rollbackSucceeded = false;
              console.error("Vehicle group membership rollback failed:", rollbackError);
            }
          }
          if (!rollbackSucceeded) {
            res.status(500).json({
              error: "A edição falhou e não foi possível reverter todas as alterações.",
            });
            return;
          }
          throw error;
        }
      }

      if (hasMetadataChanges) {
        await dependencies.auditAction(
          "vehicle_group_updated",
          "group",
          group.id,
          res.locals.authUser.id,
          {
            ...(bodyData.name !== undefined ? { name: bodyData.name } : {}),
            ...(bodyData.description !== undefined
              ? { description: bodyData.description }
              : {}),
          },
          group.organization_id,
        );
      }
      if (addedDeviceIds.length || removedDeviceIds.length) {
        await dependencies.auditAction(
          "vehicle_group_devices_updated",
          "group",
          group.id,
          res.locals.authUser.id,
          { previousDeviceIds, deviceIds, addedDeviceIds, removedDeviceIds },
          group.organization_id,
        );
      }

      if (membersOnly) {
        res.status(204).send();
        return;
      }
      res.json(updatedGroup);
    } catch (error) {
      respondWithFailure(res, "update", error);
    }
  };

  const update: RequestHandler = async (req, res): Promise<void> => {
    await updateGroup(req, res, false);
  };

  const replaceDevices: RequestHandler = async (req, res): Promise<void> => {
    await updateGroup(req, res, true);
  };

  return { list, get, create, update, replaceDevices };
}
