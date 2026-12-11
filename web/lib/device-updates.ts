export function mergeDeviceUpdates<T extends { id: number }>(
  current: readonly T[],
  updates: readonly T[],
): T[] {
  const devicesById = new Map(current.map((device) => [device.id, device]));

  for (const update of updates) {
    const existing = devicesById.get(update.id);
    devicesById.set(
      update.id,
      existing ? { ...existing, ...update } : update,
    );
  }

  return Array.from(devicesById.values());
}
