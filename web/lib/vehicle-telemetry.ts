export type VehicleTelemetryField = {
  label: "Bateria" | "Ignição" | "Sinal" | "Satélites" | "Movimento" | "Alimentação";
  value: string;
};

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function getVehicleTelemetryFields(
  attributes: Record<string, unknown> | undefined,
): VehicleTelemetryField[] {
  if (!attributes) return [];
  const fields: VehicleTelemetryField[] = [];

  const battery =
    toFiniteNumber(attributes.batteryLevel) ??
    toFiniteNumber(attributes.battery) ??
    toFiniteNumber(attributes.batteryLevelPct);
  if (battery !== null) fields.push({ label: "Bateria", value: `${battery.toFixed(battery % 1 ? 1 : 0)}%` });

  const power =
    toFiniteNumber(attributes.power) ??
    toFiniteNumber(attributes.powerVoltage) ??
    toFiniteNumber(attributes.voltage);
  if (power !== null) fields.push({
    label: "Alimentação",
    value: power < 100 ? `${power.toFixed(2)} V` : `${(power / 1000).toFixed(2)} V`,
  });

  const ignition = attributes.ignition;
  if (typeof ignition === "boolean" || typeof ignition === "string") {
    const enabled = ignition === true || String(ignition).toLowerCase() === "true";
    fields.push({ label: "Ignição", value: enabled ? "Ligada" : "Desligada" });
  }

  const rssi =
    toFiniteNumber(attributes.rssi) ??
    toFiniteNumber(attributes.gsm) ??
    toFiniteNumber(attributes.signal);
  if (rssi !== null) fields.push({ label: "Sinal", value: String(rssi) });

  const satellites =
    toFiniteNumber(attributes.sat) ??
    toFiniteNumber(attributes.satellites);
  if (satellites !== null) fields.push({
    label: "Satélites",
    value: String(Math.round(satellites)),
  });

  const motion = attributes.motion;
  if (typeof motion === "boolean" || typeof motion === "string") {
    const enabled = motion === true || String(motion).toLowerCase() === "true";
    fields.push({ label: "Movimento", value: enabled ? "Em movimento" : "Parado" });
  }

  return fields;
}
