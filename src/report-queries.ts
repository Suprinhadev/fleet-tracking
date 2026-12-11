import { z } from "zod";

const deviceTimeRangeFields = {
  deviceId: z.coerce.number().int().positive(),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
};

export const positionQuerySchema = z.object({
  deviceId: z.coerce.number().int().positive().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

export const reportRangeQuerySchema = z.object(deviceTimeRangeFields);

export const tripsBatchQuerySchema = z.object({
  deviceIds: z.array(z.coerce.number().int().positive()).min(2).max(50),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
}).superRefine((query, context) => {
  if (new Set(query.deviceIds).size !== query.deviceIds.length) {
    context.addIssue({
      code: "custom",
      path: ["deviceIds"],
      message: "Os veículos não podem estar duplicados.",
    });
  }
});

export const summaryQuerySchema = z.object({
  ...deviceTimeRangeFields,
  daily: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

export const auditQuerySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  userId: z.string().uuid().optional(),
  entityId: z.string().regex(/^[1-9]\d*$/).optional(),
  entity: z.enum([
    "alert",
    "geofence",
    "group",
    "organization",
    "plan",
    "user",
    "vehicle",
  ]).optional(),
}).superRefine((query, context) => {
    if (query.entityId && query.entity !== "vehicle") {
      context.addIssue({
        code: "custom",
        path: ["entityId"],
        message: "O identificador só pode ser filtrado para entidades veículo.",
      });
    }
  if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
    context.addIssue({
      code: "custom",
      path: ["from"],
      message: "A data inicial não pode ser posterior à data final.",
    });
  }
});
