import assert from "node:assert/strict";
import test from "node:test";
import {
  countOpenOverviewAlerts,
  formatOfflineDuration,
  getOverviewAttentionVehicles,
  summarizeOverviewFleet,
  sumOverviewStopDurationMs,
} from "../web/lib/dashboard-overview.js";

const NOW = Date.parse("2026-03-01T12:00:00.000Z");

function position(
  deviceId: number,
  fixTime: string,
  speed = 0,
  ignition?: boolean,
) {
  return {
    id: deviceId,
    deviceId,
    fixTime,
    speed,
    latitude: -25.8,
    longitude: 32.5,
    attributes: ignition === undefined ? {} : { ignition },
  };
}

test("summarizes fleet states from device connectivity and recent positions", () => {
  const summary = summarizeOverviewFleet(
    [
      { id: 1, registrationStatus: "active" },
      { id: 2, registrationStatus: "active" },
      { id: 3, registrationStatus: "active" },
      { id: 4, registrationStatus: "active" },
      { id: 5, registrationStatus: "active" },
      { id: 6, registrationStatus: "suspended" },
    ],
    [
      position(1, "2026-03-01T11:59:00.000Z", 1),
      position(2, "2026-03-01T11:59:00.000Z", 0, false),
      position(3, "2026-03-01T11:59:00.000Z", 0, true),
      position(4, "2026-03-01T11:59:00.000Z"),
      position(5, "2026-03-01T11:40:00.000Z"),
    ],
    NOW,
  );

  assert.deepEqual(summary, {
    total: 6,
    activeAssigned: 5,
    moving: 1,
    parked: 2,
    idle: 1,
    unavailable: 2,
  });
});

test("lists only offline vehicles and reports elapsed time from the last position", () => {
  const attention = getOverviewAttentionVehicles(
    [
      { id: 1, name: "Viatura 1", plate: "ABC-123" },
      { id: 2, name: "Viatura 2", plate: "DEF-456" },
      { id: 3, name: "Viatura 3" },
      { id: 4, name: "Viatura 4" },
    ],
    [
      position(1, "2026-03-01T11:59:00.000Z", 1),
      position(2, "2026-03-01T04:30:00.000Z"),
      position(4, "2026-03-01T11:40:00.000Z"),
    ],
    NOW,
  );

  assert.deepEqual(attention.map(({ id, offlineDurationMs }) => ({
    id,
    offlineDurationMs,
  })), [
    { id: 3, offlineDurationMs: null },
    { id: 2, offlineDurationMs: 7.5 * 60 * 60_000 },
  ]);
  assert.equal(formatOfflineDuration(attention[1].offlineDurationMs ?? 0), "7 h 30 min");
});

test("counts only open alerts belonging to supported dashboard categories", () => {
  const counts = countOpenOverviewAlerts([
    { type: "deviceOverspeed", status: "open" },
    { type: "ignitionOn", status: "open" },
    { type: "ignitionOff", status: "open" },
    { type: "alarm", status: "open", attributes: { alarm: "lowBattery" } },
    { type: "deviceOffline", status: "open" },
    { type: "geofenceEnter", status: "open" },
    { type: "overspeed", status: "resolved" },
    { type: "maintenance", status: "open" },
  ]);

  assert.deepEqual(counts, {
    overspeed: 1,
    ignition: 2,
    batteryOrOffline: 2,
    geofence: 1,
  });
});

test("sums actual stop durations and skips invalid intervals", () => {
  assert.equal(sumOverviewStopDurationMs([
    {
      startTime: "2026-03-01T09:00:00Z",
      endTime: "2026-03-01T09:30:00Z",
      duration: 30 * 60_000,
    },
    {
      startTime: "2026-03-01T10:00:00Z",
      endTime: "2026-03-01T10:15:00Z",
    },
    {
      startTime: "invalid",
      endTime: "2026-03-01T11:00:00Z",
    },
  ]), 45 * 60_000);
});
