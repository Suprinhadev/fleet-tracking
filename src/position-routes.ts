import type { RequestHandler } from "express";
import type { AppUser } from "./auth.js";
import { getPlaybackRangeError } from "./permissions.js";
import { positionQuerySchema } from "./report-queries.js";

type PositionQuery = ReturnType<typeof positionQuerySchema.parse>;

export function createPositionHandler(dependencies: {
  getDeviceScope: (user: AppUser) => Promise<number[] | undefined>;
  getPositions: (query: PositionQuery) => Promise<Array<{ deviceId: number }>>;
}): RequestHandler {
  return async (req, res) => {
    const parsed = positionQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());
    if (parsed.data.from || parsed.data.to) {
      if (!parsed.data.from || !parsed.data.to) {
        return res.status(400).json({ error: "É necessário indicar o intervalo completo" });
      }
      const playbackError = getPlaybackRangeError(
        res.locals.appUser, parsed.data.from, parsed.data.to,
      );
      if (playbackError) return res.status(403).json({ error: playbackError });
    }
    try {
      const deviceIds = await dependencies.getDeviceScope(res.locals.appUser);
      if (deviceIds && !deviceIds.length) return res.json([]);
      if (deviceIds && parsed.data.deviceId !== undefined &&
          !deviceIds.includes(parsed.data.deviceId)) return res.json([]);
      const positions = await dependencies.getPositions(parsed.data);
      const allowed = deviceIds && new Set(deviceIds);
      res.json(allowed ? positions.filter((position) => allowed.has(position.deviceId)) : positions);
    } catch (error) {
      res.status(502).json({ error: (error as Error).message });
    }
  };
}
