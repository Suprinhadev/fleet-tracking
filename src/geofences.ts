export type GeofenceQuery = {
  deviceId: number;
};

export async function filterGeofencesByOwnership<T extends { id: number }>(
  geofences: T[],
  organizationIds: string[],
  ownerships: Array<{ traccar_geofence_id: number; organization_id: string }>,
  adminDeviceIds: number[],
  getLinks: (id: number) => Promise<{ deviceIds: number[]; groupIds: number[] }>,
): Promise<T[]> {
  const owned = new Set(ownerships
    .filter((row) => organizationIds.includes(row.organization_id))
    .map((row) => Number(row.traccar_geofence_id)));
  const adminDevices = new Set(adminDeviceIds);
  const visible: T[] = [];
  for (const geofence of geofences) {
    if (!owned.has(geofence.id)) continue;
    const links = await getLinks(geofence.id);
    if (links.deviceIds.length && !links.groupIds.length &&
        links.deviceIds.every((id) => adminDevices.has(id))) {
      visible.push(geofence);
    }
  }
  return visible;
}

export async function assignGeofenceToDevices(
  deviceIds: number[],
  geofenceId: number,
  assignPermission: (permission: { deviceId: number; geofenceId: number }) => Promise<void>,
): Promise<void> {
  for (const deviceId of [...new Set(deviceIds)]) {
    await assignPermission({ deviceId, geofenceId });
  }
}

export function canAccessGeofenceDevices(
  role: string,
  requestedDeviceIds: number[],
  visibleDeviceIds: number[] | undefined,
): boolean {
  if (requestedDeviceIds.some((deviceId) =>
    !Number.isSafeInteger(deviceId) || deviceId <= 0
  )) return false;
  if (role === "developer") return true;
  if (!visibleDeviceIds) return false;

  const allowedDeviceIds = new Set(visibleDeviceIds);
  return requestedDeviceIds.every((deviceId) => allowedDeviceIds.has(deviceId));
}

export async function getGeofencesForUser<T extends { id: number }>(
  role: string,
  deviceIds: number[],
  fetchGeofences: (query?: GeofenceQuery) => Promise<T[]>,
): Promise<T[]> {
  if (role === "developer") return fetchGeofences();

  const allowedDeviceIds = [...new Set(deviceIds)]
    .filter((deviceId) => Number.isSafeInteger(deviceId) && deviceId > 0);
  const geofences = new Map<number, T>();

  for (let index = 0; index < allowedDeviceIds.length; index += 10) {
    const batch = allowedDeviceIds.slice(index, index + 10);
    const results = await Promise.all(
      batch.map((deviceId) => fetchGeofences({ deviceId })),
    );
    for (const result of results) {
      for (const geofence of result) geofences.set(geofence.id, geofence);
    }
  }

  return [...geofences.values()];
}
