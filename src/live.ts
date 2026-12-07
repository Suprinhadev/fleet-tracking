import type { Response } from "express";
import type { AppUser } from "./auth.js";
import { filterLiveMessageForUser } from "./permissions.js";
import type { LiveMessage } from "./types.js";

type LiveUser = Pick<AppUser, "id" | "role" | "deviceIds" | "organizationId" | "effectivePermissions"> & {
  sessionId: string | null;
};

const clients = new Map<Response, LiveUser>();

export function addLiveClient(
  res: Response,
  appUser: Pick<AppUser, "id" | "role" | "deviceIds" | "organizationId" | "effectivePermissions">,
  sessionId: string | null = null,
) {
  clients.set(res, {
    id: appUser.id,
    role: appUser.role,
    deviceIds: [...appUser.deviceIds],
    organizationId: appUser.organizationId,
    effectivePermissions: [...appUser.effectivePermissions],
    sessionId,
  });
  res.on("close", () => clients.delete(res));
}

export function removeLiveClient(res: Response) {
  clients.delete(res);
}

export function invalidateLiveNonDeveloperClients() {
  const payload = `data: ${JSON.stringify({ accessChanged: true })}\n\n`;
  for (const [response, appUser] of clients) {
    if (appUser.role === "developer") continue;
    response.write(payload);
    response.end();
    clients.delete(response);
  }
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

export async function broadcastLive(
  message: LiveMessage,
  getOwnerDeviceIds: (organizationId: string, deviceIds: number[]) => Promise<number[]>,
) {
  const candidates = new Set<number>();
  for (const [items, field] of [
    [message.devices, "id"],
    [message.positions, "deviceId"],
    [message.events, "deviceId"],
  ] as const) {
    for (const item of items || []) {
      if (typeof item !== "object" || item === null) continue;
      const id: unknown = Reflect.get(item, field);
      if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) candidates.add(id);
    }
  }
  const scopes = new Map<string, Promise<number[]>>();
  await Promise.all([...clients].map(async ([client, appUser]) => {
    let scopedUser = appUser;
    if (appUser.role === "owner") {
      const organizationId = appUser.organizationId;
      let scope = organizationId ? scopes.get(organizationId) : undefined;
      if (organizationId && !scope) {
        scope = candidates.size
          ? getOwnerDeviceIds(organizationId, [...candidates])
          : Promise.resolve([]);
        scopes.set(organizationId, scope);
      }
      try {
        const currentIds = scope ? await scope : [];
        scopedUser = {
          ...appUser,
          deviceIds: currentIds,
        };
      } catch {
        console.error("Could not verify live owner device scope");
        client.end();
        clients.delete(client);
        return;
      }
    }
    if (clients.get(client) !== appUser) return;
    const filteredMessage = filterLiveMessageForUser(scopedUser, message);
    client.write(`data: ${JSON.stringify(filteredMessage)}\n\n`);
  }));
}
