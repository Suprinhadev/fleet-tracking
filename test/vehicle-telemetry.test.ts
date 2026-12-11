import assert from "node:assert/strict";
import test from "node:test";
import { getVehicleTelemetryFields } from "../web/lib/vehicle-telemetry.js";

test("extracts normalised battery, ignition and movement telemetry", () => {
  assert.deepEqual(
    getVehicleTelemetryFields({
      batteryLevel: 87,
      ignition: true,
      rssi: "-68",
      sat: "12",
      motion: "true",
      power: 12.6,
    }),
    [
      { label: "Bateria", value: "87%" },
      { label: "Alimentação", value: "12.60 V" },
      { label: "Ignição", value: "Ligada" },
      { label: "Sinal", value: "-68" },
      { label: "Satélites", value: "12" },
      { label: "Movimento", value: "Em movimento" },
    ],
  );
});

test("extracts known battery aliases and excludes unavailable fields", () => {
  assert.deepEqual(
    getVehicleTelemetryFields({ batteryLevelPct: 42, ignition: "false" }),
    [
      { label: "Bateria", value: "42%" },
      { label: "Ignição", value: "Desligada" },
    ],
  );
  assert.deepEqual(getVehicleTelemetryFields(undefined), []);
});
