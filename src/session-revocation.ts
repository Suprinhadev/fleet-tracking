type SessionClaims = {
  issuedAt: number;
  sessionId: string | null;
};

export function getSessionClaims(token: string): SessionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    if (
      typeof payload !== "object" ||
      payload === null ||
      typeof Reflect.get(payload, "iat") !== "number"
    ) {
      return null;
    }

    const issuedAt = Reflect.get(payload, "iat");
    if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) return null;

    const rawSessionId = Reflect.get(payload, "session_id");
    const sessionId =
      typeof rawSessionId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawSessionId)
        ? rawSessionId
        : null;

    return { issuedAt, sessionId };
  } catch {
    return null;
  }
}

export function wasTokenRevoked(
  token: string,
  revokedAt: string | null | undefined,
): boolean {
  if (!revokedAt) return false;
  const revokedAtMs = Date.parse(revokedAt);
  const claims = getSessionClaims(token);
  if (!Number.isFinite(revokedAtMs) || !claims || !claims.sessionId) return true;
  return claims.issuedAt * 1000 <= revokedAtMs;
}
