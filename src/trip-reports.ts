import { Router, type RequestHandler, type Response } from "express";
import type { PermissionUser } from "./permissions.js";
import { reportRangeQuerySchema, tripsBatchQuerySchema } from "./report-queries.js";

type TripReportParams = {
  deviceId: number;
  from: string;
  to: string;
};

type TripReportsRouterOptions = {
  authenticate: RequestHandler;
  requireTripsPermission: RequestHandler;
  getUser: (response: Response) => PermissionUser;
  canViewDevices: (user: PermissionUser, deviceIds: number[]) => Promise<boolean>;
  getPlaybackRangeError: (user: PermissionUser, from: string, to: string) => string | null;
  getTrips: (params: TripReportParams) => Promise<unknown[]>;
  onFetchError?: (deviceId: number, error: unknown) => void;
};

type TripsBatchResult = {
  tripsByDevice: Record<string, unknown[]>;
  failedDeviceIds: number[];
  errors: Array<{ deviceId: number; error: unknown }>;
};

export async function fetchTripsForDevices(
  deviceIds: number[],
  range: Omit<TripReportParams, "deviceId">,
  getTrips: (params: TripReportParams) => Promise<unknown[]>,
): Promise<TripsBatchResult> {
  const tripsByDevice: Record<string, unknown[]> = {};
  const failedDeviceIds: number[] = [];
  const errors: TripsBatchResult["errors"] = [];

  for (let offset = 0; offset < deviceIds.length; offset += 4) {
    const batch = await Promise.all(deviceIds.slice(offset, offset + 4).map(async (deviceId) => {
      try {
        const trips = await getTrips({ deviceId, ...range });
        if (!Array.isArray(trips)) throw new TypeError("Traccar returned an invalid trips report.");
        return { deviceId, trips };
      } catch (error) {
        return { deviceId, error };
      }
    }));

    for (const result of batch) {
      if ("error" in result) {
        failedDeviceIds.push(result.deviceId);
        errors.push({ deviceId: result.deviceId, error: result.error });
      } else {
        tripsByDevice[String(result.deviceId)] = result.trips;
      }
    }
  }

  return { tripsByDevice, failedDeviceIds, errors };
}

export function createTripReportsRouter(options: TripReportsRouterOptions) {
  const router = Router();
  const middleware = [options.authenticate, options.requireTripsPermission] as const;

  router.get("/", ...middleware, async (request, response) => {
    const parsed = reportRangeQuerySchema.safeParse(request.query);
    if (!parsed.success) return response.status(400).json(parsed.error.flatten());

    const user = options.getUser(response);
    const playbackError = options.getPlaybackRangeError(user, parsed.data.from, parsed.data.to);
    if (playbackError) return response.status(403).json({ error: playbackError });

    try {
      if (!await options.canViewDevices(user, [parsed.data.deviceId])) {
        return response.status(403).json({ error: "Acesso negado ao veículo" });
      }
      const trips = await options.getTrips(parsed.data);
      response.setHeader("Cache-Control", "private, max-age=15");
      return response.json(trips);
    } catch (error) {
      return response.status(502).json({ error: (error as Error).message });
    }
  });

  router.get("/batch", ...middleware, async (request, response) => {
    const parsed = tripsBatchQuerySchema.safeParse(request.query);
    if (!parsed.success) return response.status(400).json(parsed.error.flatten());

    const user = options.getUser(response);
    const playbackError = options.getPlaybackRangeError(user, parsed.data.from, parsed.data.to);
    if (playbackError) return response.status(403).json({ error: playbackError });

    try {
      if (!await options.canViewDevices(user, parsed.data.deviceIds)) {
        return response.status(403).json({ error: "Acesso negado a um ou mais veículos" });
      }

      const result = await fetchTripsForDevices(
        parsed.data.deviceIds,
        { from: parsed.data.from, to: parsed.data.to },
        options.getTrips,
      );
      for (const failure of result.errors) {
        options.onFetchError?.(failure.deviceId, failure.error);
      }
      response.setHeader("Cache-Control", "private, max-age=15");
      return response.json({
        tripsByDevice: result.tripsByDevice,
        failedDeviceIds: result.failedDeviceIds,
      });
    } catch (error) {
      return response.status(502).json({ error: (error as Error).message });
    }
  });

  return router;
}
