import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppUser } from "./auth.js";
import { getPlaybackRangeError } from "./permissions.js";

const deviceIdSchema = z.string().regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER));

const batchQuerySchema = z.object({
  deviceIds: z.union([deviceIdSchema, z.array(deviceIdSchema).min(1).max(50)])
    .transform((value) => [...new Set(Array.isArray(value) ? value : [value])]),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
}).strict().refine((value) => Date.parse(value.from) <= Date.parse(value.to), {
  message: "O início do intervalo não pode ser posterior ao fim.",
  path: ["from"],
});

export function createTripsBatchHandler(dependencies: {
  getAllowedDeviceIds: (user: AppUser, requestedIds: number[]) => Promise<number[]>;
  getTrips: (query: { deviceId: number; from: string; to: string }) => Promise<unknown>;
}): RequestHandler {
  return async (req, res) => {
    const parsed = batchQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());

    const user = res.locals.appUser as AppUser;
    const { deviceIds, from, to } = parsed.data;
    const playbackError = getPlaybackRangeError(user, from, to);
    if (playbackError) return res.status(403).json({ error: playbackError });

    let allowedIds: number[];
    try {
      const allowed = new Set(await dependencies.getAllowedDeviceIds(user, deviceIds));
      allowedIds = deviceIds.filter((id) => allowed.has(id));
    } catch (error) {
      console.error("Could not verify trip batch device scope:", error);
      return res.status(503).json({ error: "Não foi possível verificar o acesso aos veículos." });
    }

    const tripsByDevice: Record<string, unknown[]> = {};
    const failedDeviceIds: number[] = [];
    for (let offset = 0; offset < allowedIds.length; offset += 4) {
      const batch = allowedIds.slice(offset, offset + 4);
      const results = await Promise.all(batch.map(async (deviceId) => {
        try {
          const trips = await dependencies.getTrips({ deviceId, from, to });
          if (!Array.isArray(trips) || trips.some((trip) =>
            !trip || typeof trip !== "object" ||
            ("deviceId" in trip && trip.deviceId !== deviceId)
          )) throw new Error("Invalid Traccar trip response");
          return { deviceId, trips };
        } catch (error) {
          console.error(`Could not load trips for device ${deviceId}:`, error);
          return { deviceId, trips: null };
        }
      }));
      for (const result of results) {
        if (result.trips === null) failedDeviceIds.push(result.deviceId);
        else tripsByDevice[String(result.deviceId)] = result.trips;
      }
    }
    return res.json({ tripsByDevice, failedDeviceIds });
  };
}
