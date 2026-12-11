export type VehicleGroupMemberReference = {
  traccar_device_id: number;
  group_id?: string;
};

export function uniqueVehicleGroupDeviceIds(deviceIds: number[]): number[] {
  return [...new Set(deviceIds)];
}

export function findVehicleGroupConflicts(
  deviceIds: number[],
  existingMembers: VehicleGroupMemberReference[],
  targetGroupId?: string,
): number[] {
  const requestedIds = new Set(deviceIds);
  return [...new Set(existingMembers
    .filter((member) =>
      requestedIds.has(member.traccar_device_id) &&
      (targetGroupId === undefined || member.group_id !== targetGroupId),
    )
    .map((member) => member.traccar_device_id))];
}
