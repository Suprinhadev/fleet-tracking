import {
  ipKeyGenerator,
  rateLimit,
  type RateLimitRequestHandler,
} from "express-rate-limit";
import type { Request } from "express";

type RateLimitSettings = {
  windowMs?: number;
  unauthenticatedLimit?: number;
  standardLimit?: number;
  expensiveReadLimit?: number;
  tripsLimit?: number;
  writeLimit?: number;
  accountSecurityLimit?: number;
};

export type ApiRateLimiters = {
  unauthenticated: RateLimitRequestHandler;
  authenticated: (request: Request) => RateLimitRequestHandler;
};

type AuthenticatedRateLimitTier =
  | "standard"
  | "expensiveRead"
  | "trips"
  | "write"
  | "accountSecurity";

const rateLimitMessage = {
  error: "Demasiados pedidos. Tente novamente mais tarde.",
};

function getRoutePath(request: Request): string {
  const routePath = request.route?.path;
  if (typeof routePath === "string") return routePath;
  if (Array.isArray(routePath)) return routePath.join("|");
  return request.path;
}

function getRouteKey(request: Request): string {
  return `${request.method.toUpperCase()}:${request.baseUrl}${getRoutePath(request)}`;
}

function getClientIpKey(request: Request): string {
  const ipAddress = request.ip || request.socket.remoteAddress || "unknown";
  return `ip:${ipKeyGenerator(ipAddress)}:${getRouteKey(request)}`;
}

function getAuthenticatedRateLimitTier(request: Request): AuthenticatedRateLimitTier {
  const method = request.method.toUpperCase();
  const routePath = `${request.baseUrl}${getRoutePath(request)}`;

  if (method === "GET" && routePath === "/api/reports/trips") {
    return "trips";
  }

  if (
    method === "GET" &&
    (
      routePath.startsWith("/api/reports/") ||
      routePath === "/api/positions" ||
      routePath === "/api/events"
    )
  ) {
    return "expensiveRead";
  }

  if (
    method === "POST" &&
    (
      routePath === "/api/access/me/password" ||
      routePath === "/api/access/me/revoke-sessions"
    )
  ) {
    return "accountSecurity";
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    return "write";
  }

  return "standard";
}

function getLimitFromEnvironment(
  name: string,
  override: number | undefined,
  fallback: number,
): number {
  const rawValue = override === undefined ? process.env[name] : String(override);
  if (rawValue === undefined) return fallback;

  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

export function getTrustProxySetting(value: string | undefined): 1 | false {
  return value === "1" ? 1 : false;
}

export function createApiRateLimiters(
  settings: RateLimitSettings = {},
): ApiRateLimiters {
  const windowMs = settings.windowMs ?? 60_000;
  const unauthenticatedLimit = getLimitFromEnvironment(
    "RATE_LIMIT_UNAUTHENTICATED_PER_MINUTE",
    settings.unauthenticatedLimit,
    10,
  );
  const standardLimit = getLimitFromEnvironment(
    "RATE_LIMIT_STANDARD_PER_MINUTE",
    settings.standardLimit,
    120,
  );
  const expensiveReadLimit = getLimitFromEnvironment(
    "RATE_LIMIT_EXPENSIVE_READ_PER_MINUTE",
    settings.expensiveReadLimit,
    20,
  );
  const tripsLimit = getLimitFromEnvironment(
    "RATE_LIMIT_TRIPS_PER_MINUTE",
    settings.tripsLimit,
    1200,
  );
  const writeLimit = getLimitFromEnvironment(
    "RATE_LIMIT_WRITE_PER_MINUTE",
    settings.writeLimit,
    10,
  );
  const accountSecurityLimit = getLimitFromEnvironment(
    "RATE_LIMIT_ACCOUNT_SECURITY_PER_MINUTE",
    settings.accountSecurityLimit,
    3,
  );

  const createLimiter = (
    limit: number,
    keyGenerator: (request: Request) => string,
  ): RateLimitRequestHandler =>
    rateLimit({
      windowMs,
      limit,
      keyGenerator,
      standardHeaders: "draft-6",
      legacyHeaders: false,
      skip: (request) => request.method === "OPTIONS",
      message: rateLimitMessage,
    });

  const authenticatedKey = (request: Request): string => {
    const userId = request.res?.locals?.appUser?.id;
    if (typeof userId !== "string") return getClientIpKey(request);
    return `user:${userId}:${getRouteKey(request)}`;
  };

  const userLimiters: Record<AuthenticatedRateLimitTier, RateLimitRequestHandler> = {
    standard: createLimiter(standardLimit, authenticatedKey),
    expensiveRead: createLimiter(expensiveReadLimit, authenticatedKey),
    trips: createLimiter(tripsLimit, authenticatedKey),
    write: createLimiter(writeLimit, authenticatedKey),
    accountSecurity: createLimiter(accountSecurityLimit, authenticatedKey),
  };

  return {
    unauthenticated: createLimiter(unauthenticatedLimit, getClientIpKey),
    authenticated: (request) =>
      userLimiters[getAuthenticatedRateLimitTier(request)],
  };
}
