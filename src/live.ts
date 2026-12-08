import type { Response } from "express";
import type { AppUser } from "./auth.js";
import { filterLiveMessageForUser } from "./permissions.js";
import type { LiveMessage } from "./types.js";

type LiveUser = Pick<AppUser, "id" | "role" | "deviceIds" | "organizationId" | "effectivePermissions"> & {
  sessionId: string | null;
};

const clients = new Map<Response, LiveUser>();
let liveAccessGeneration = 0;

export function getLiveAccessGeneration() {
  return liveAccessGeneration;
}
const ownerScopes = new Map<string, {
  expiresAt: number;
  promise: Promise<number[]>;
}>();
let ownerScopeGeneration = 0;

export function invalidateOwnerScopeCache() {
  ownerScopeGeneration++;
  ownerScopes.clear();
}

async function getCachedOwnerScope(
  organizationId: string,
  getOwnerDeviceIds: (organizationId: string) => Promise<number[]>,
): Promise<{ deviceIds: number[]; generation: number }> {
  while (true) {
    const generation = ownerScopeGeneration;
    const now = Date.now();
    for (const [id, entry] of ownerScopes) {
      if (entry.expiresAt <= now) ownerScopes.delete(id);
    }
    let entry = ownerScopes.get(organizationId);
    if (!entry) {
      const promise = getOwnerDeviceIds(organizationId);
      entry = { expiresAt: Number.POSITIVE_INFINITY, promise };
      ownerScopes.set(organizationId, entry);
      const currentEntry = entry;
      void promise.then(
        () => {
          if (ownerScopes.get(organizationId) === currentEntry) {
            currentEntry.expiresAt = Date.now();
          }
        },
        () => {
          if (ownerScopes.get(organizationId) === currentEntry) {
            ownerScopes.delete(organizationId);
          }
        },
      );
    }
    const deviceIds = await entry.promise;
    if (generation === ownerScopeGeneration) return { deviceIds, generation };
  }
}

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
  liveAccessGeneration++;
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
  getOwnerDeviceIds: (organizationId: string) => Promise<number[]>,
) {
  await Promise.all([...clients].map(async ([client, appUser]) => {
    let scopedUser = appUser;
    if (appUser.role !== "developer") {
      const organizationId = appUser.organizationId;
      try {
        let currentIds: number[] = [];
        if (organizationId) {
          let scope = await getCachedOwnerScope(organizationId, getOwnerDeviceIds);
          while (scope.generation !== ownerScopeGeneration) {
            scope = await getCachedOwnerScope(organizationId, getOwnerDeviceIds);
          }
          currentIds = scope.deviceIds;
        }
        scopedUser = {
          ...appUser,
          deviceIds: appUser.role === "owner"
            ? currentIds
            : appUser.deviceIds.filter((id) => currentIds.includes(id)),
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
