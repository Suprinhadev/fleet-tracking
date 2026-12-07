import type { Response } from "express";
import type { AppUser } from "./auth.js";
import { filterLiveMessageForUser } from "./permissions.js";
import type { LiveMessage } from "./types.js";

type LiveUser = Pick<AppUser, "id" | "role" | "deviceIds" | "organizationId"> & {
  sessionId: string | null;
};

const clients = new Map<Response, LiveUser>();

export function addLiveClient(
  res: Response,
  appUser: Pick<AppUser, "id" | "role" | "deviceIds" | "organizationId">,
  sessionId: string | null = null,
) {
  clients.set(res, {
    id: appUser.id,
    role: appUser.role,
    deviceIds: [...appUser.deviceIds],
    organizationId: appUser.organizationId,
    sessionId,
  });
  res.on("close", () => clients.delete(res));
}

export function removeLiveClient(res: Response) {
  clients.delete(res);
}

export function invalidateLiveClientsForUser(
  userId: string,
  accessRevoked: boolean,
  keepSessionId?: string | null,
) {
  const message: LiveMessage = accessRevoked
    ? { accessRevoked: true }
    : { accessChanged: true };
  const payload = `data: ${JSON.stringify(message)}\n\n`;
  for (const [response, appUser] of clients) {
    if (appUser.id !== userId) continue;
    if (keepSessionId && appUser.sessionId === keepSessionId) continue;
    response.write(payload);
    response.end();
    clients.delete(response);
  }
}

export function invalidateLiveClientsForOrganizations(
  organizationIds: string[],
  accessRevoked: boolean,
) {
  const affectedOrganizations = new Set(organizationIds);
  const message: LiveMessage = accessRevoked
    ? { accessRevoked: true }
    : { accessChanged: true };
  const payload = `data: ${JSON.stringify(message)}\n\n`;
  for (const [response, appUser] of clients) {
    if (!appUser.organizationId || !affectedOrganizations.has(appUser.organizationId)) {
      continue;
    }
    response.write(payload);
    response.end();
    clients.delete(response);
  }
}

export function broadcastLive(message: LiveMessage) {
  for (const [client, appUser] of clients) {
    const filteredMessage = filterLiveMessageForUser(appUser, message);
    client.write(`data: ${JSON.stringify(filteredMessage)}\n\n`);
  }
}
