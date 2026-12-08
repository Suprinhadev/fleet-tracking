import type { RequestHandler } from "express";
import type { AppUser } from "./auth.js";
import { redactAuditDetails } from "./audit.js";
import { hasPermission } from "./permissions.js";
import { auditQuerySchema } from "./report-queries.js";

type AuditEntry = {
  id: number;
  action: string;
  entity_type: string;
  entity_id: string | null;
  user_id: string | null;
  details: unknown;
  created_at: string;
  organization_id: string | null;
};

type AuditFilters = {
  from?: string;
  to?: string;
  entity?: string;
  page: number;
  pageSize: number;
};

export type AuditVisibilityScope =
  | { kind: "global" }
  | {
      kind: "organization";
      actorId: string;
      organizationIds: string[];
    }
  | {
      kind: "assigned_devices";
      actorId: string;
      deviceIds: number[];
      alertEventIds: number[];
    };

type AuditPage = {
  rows: AuditEntry[];
  count: number;
};

type AuditRouteDependencies = {
  getOwnerOrganizationIds: (organizationId: string) => Promise<string[]>;
  getAlertEventIds: (deviceIds: number[]) => Promise<number[]>;
  listAuditPage: (
    scope: AuditVisibilityScope,
    filters: AuditFilters,
    offset: number,
  ) => Promise<AuditPage>;
  getActorDisplayNames: (userIds: string[]) => Promise<Map<string, string>>;
};

const auditRoles = new Set(["developer", "owner", "manager", "dispatcher"]);

export function buildAuditVisibilityFilter(
  scope: Exclude<AuditVisibilityScope, { kind: "global" }>,
): string {
  if (scope.kind === "organization") {
    const filters = [`and(user_id.eq.${scope.actorId},organization_id.is.null)`];
    if (scope.organizationIds.length) {
      filters.unshift(`organization_id.in.(${scope.organizationIds.join(",")})`);
    }
    return filters.join(",");
  }

  const filters = [`user_id.eq.${scope.actorId}`];
  for (const deviceId of scope.deviceIds) {
    filters.push(
      `and(entity_type.eq.vehicle,entity_id.eq.${deviceId})`,
      `details->deviceIds.cs.[${deviceId}]`,
    );
  }
  for (const eventId of scope.alertEventIds) {
    filters.push(`and(entity_type.eq.alert,entity_id.eq.${eventId})`);
  }
  return filters.join(",");
}

export function createAuditHandler(
  dependencies: AuditRouteDependencies,
): RequestHandler {
  return async (req, res): Promise<void> => {
    const appUser = res.locals.appUser as AppUser | undefined;
    if (
      !appUser ||
      !auditRoles.has(appUser.role) ||
      !hasPermission(appUser, "audit.view")
    ) {
      res.status(403).json({ error: "Permissão insuficiente" });
      return;
    }

    const parsed = auditQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Filtros de auditoria inválidos." });
      return;
    }

    try {
      let scope: AuditVisibilityScope;
      if (appUser.role === "developer") {
        scope = { kind: "global" };
      } else if (appUser.role === "owner") {
        const organizationIds = appUser.organizationId
          ? await dependencies.getOwnerOrganizationIds(appUser.organizationId)
          : [];
        scope = {
          kind: "organization",
          actorId: appUser.id,
          organizationIds,
        };
      } else {
        const deviceIds = [...new Set(appUser.deviceIds)]
          .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0);
        const alertEventIds = deviceIds.length
          ? [...new Set(await dependencies.getAlertEventIds(deviceIds))]
            .filter((eventId) => Number.isSafeInteger(eventId) && eventId > 0)
          : [];
        scope = {
          kind: "assigned_devices",
          actorId: appUser.id,
          deviceIds,
          alertEventIds,
        };
      }

      const offset = (parsed.data.page - 1) * parsed.data.pageSize;
      const { rows, count } = await dependencies.listAuditPage(
        scope,
        parsed.data,
        offset,
      );
      const userIds = [...new Set(
        rows
          .map((entry) => entry.user_id)
          .filter((userId): userId is string => typeof userId === "string"),
      )];
      const displayNameByUserId = userIds.length
        ? await dependencies.getActorDisplayNames(userIds)
        : new Map<string, string>();

      res.json({
        entries: rows.map((entry) => ({
          id: entry.id,
          action: entry.action,
          entity_type: entry.entity_type,
          entity_id: entry.entity_id,
          user_id: entry.user_id,
          actor_display_name: entry.user_id
            ? displayNameByUserId.get(entry.user_id) || null
            : null,
          details: redactAuditDetails(entry.details),
          created_at: entry.created_at,
        })),
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        total: count,
        totalPages: Math.ceil(count / parsed.data.pageSize),
      });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  };
}
