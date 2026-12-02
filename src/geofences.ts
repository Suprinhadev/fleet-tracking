export type GeofenceQuery = {
  deviceId: number;
};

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
