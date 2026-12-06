import cors from "cors";

function isExactHttpOrigin(value: string): boolean {
  if (!value || value.includes("*")) return false;

  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

export function parseCorsOrigins(
  value: string | undefined,
  warn: (message: string) => void = console.warn,
): string[] {
  if (!value?.trim()) {
    warn("CORS_ORIGINS is empty; requests with an Origin header will not be allowed.");
    return [];
  }

  const origins = value.split(",").map((origin) => origin.trim());
  if (origins.some((origin) => !isExactHttpOrigin(origin))) {
    warn("CORS_ORIGINS is malformed; requests with an Origin header will not be allowed.");
    return [];
  }

  return [...new Set(origins)];
}

export function createCorsMiddleware(allowedOrigins: readonly string[]) {
  return cors({
    origin(origin, callback) {
      if (!origin) {
        callback(null, false);
        return;
      }

      callback(null, allowedOrigins.includes(origin));
    },
    allowedHeaders: ["Authorization", "Content-Type"],
  });
}
