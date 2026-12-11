export function mergeDeviceUpdates<T extends { id: number; name: string }>(
  current: readonly T[],
  updates: readonly T[],
): T[] {
  const devices = new Map(current.map((device) => [device.id, device]));
  for (const update of updates) {
    const previous = devices.get(update.id);
    if (previous) {
      const defined = Object.fromEntries(
        Object.entries(update).filter(([, value]) => value !== undefined),
      );
      devices.set(update.id, { ...previous, ...defined });
    } else if (typeof update.name === "string" && update.name.trim()) {
      devices.set(update.id, update);
    }
  }
  return Array.from(devices.values());
}
