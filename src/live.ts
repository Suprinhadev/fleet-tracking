import type { Response } from "express";
import type { AppUser } from "./auth.js";
import { filterLiveMessageForUser } from "./permissions.js";
import type { LiveMessage } from "./types.js";

type LiveUser = Pick<
  AppUser,
  "id" | "role" | "deviceIds" | "organizationId" | "effectivePermissions"
> & {
  excludedDeviceIds: number[];
};

const clients = new Map<Response, LiveUser>();

export function addLiveClient(
  res: Response,
  appUser: Pick<
    AppUser,
    "id" | "role" | "deviceIds" | "organizationId" | "effectivePermissions"
  >,
  excludedDeviceIds: number[] = [],
) {
  clients.set(res, {
    id: appUser.id,
    role: appUser.role,
    deviceIds: [...appUser.deviceIds],
    organizationId: appUser.organizationId,
    effectivePermissions: [...appUser.effectivePermissions],
    excludedDeviceIds: [...excludedDeviceIds],
  });
  res.on("close", () => clients.delete(res));
}

export function markDeviceDeleted(deviceId: number) {
  for (const appUser of clients.values()) {
    if (appUser.role === "developer") continue;
    if (!appUser.excludedDeviceIds.includes(deviceId)) {
      appUser.excludedDeviceIds.push(deviceId);
    }
  }
}

export function markDeviceRestored(deviceId: number) {
  for (const appUser of clients.values()) {
    appUser.excludedDeviceIds = appUser.excludedDeviceIds.filter((id) => id !== deviceId);
  }
}

export function removeLiveClient(res: Response) {
  clients.delete(res);
}

export function invalidateLiveClientsForUser(userId: string, accessRevoked: boolean) {
  const message: LiveMessage = accessRevoked
    ? { accessRevoked: true }
    : { accessChanged: true };
  const payload = `data: ${JSON.stringify(message)}\n\n`;
  for (const [response, appUser] of clients) {
    if (appUser.id !== userId) continue;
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
