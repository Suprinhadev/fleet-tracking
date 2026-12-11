import { rateLimit } from "express-rate-limit";

export function createApiRateLimiter(
  limit = 120,
  windowMs = 60_000,
) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-6",
    legacyHeaders: false,
    skip: (request) => request.method === "OPTIONS",
    message: { error: "Demasiados pedidos. Tente novamente mais tarde." },
  });
}
