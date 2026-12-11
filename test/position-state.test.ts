import assert from "node:assert/strict";
import test from "node:test";
import {
  getLivePositionStatus,
  getVehicleState,
  isValidCoordinates,
  mergeLatestPositions,
} from "../web/lib/position-state.js";

const NOW = Date.parse("2026-03-01T12:00:00.000Z");

function position(
  deviceId: number,
  id: number,
  fixTime: string,
  speed = 0,
) {
  return { id, deviceId, fixTime, speed };
}

test("position updates keep the newest fix per device across REST and live events", () => {
  const latest = position(1, 12, "2026-03-01T11:59:30.000Z", 2);
  const merged = mergeLatestPositions(
    [latest, position(2, 20, "2026-03-01T11:59:00.000Z")],
    [
      position(1, 10, "2026-03-01T11:58:00.000Z"),
      position(2, 21, "2026-03-01T11:59:10.000Z", 1),
    ],
  );

  assert.deepEqual(merged, [
    latest,
    position(2, 21, "2026-03-01T11:59:10.000Z", 1),
  ]);
});

test("stationary vehicles are parked without requiring an ignition reading", () => {
  const recent = position(1, 1, "2026-03-01T11:59:00.000Z");
  for (const ignition of [false, undefined, null]) {
    assert.equal(getVehicleState({ ...recent, attributes: { ignition } }, NOW), "parked");
  }
  assert.equal(getVehicleState({ ...recent, attributes: { ignition: true } }, NOW), "idle");
  assert.equal(getVehicleState({ ...recent, speed: 2 }, NOW), "moving");
  assert.equal(getVehicleState({ ...recent, speed: Number.NaN }, NOW), "unknown");
});

test("vehicle status observes communication and position age boundaries", () => {
  const atLimit = position(1, 1, "2026-03-01T11:30:00.000Z");
  const expired = position(1, 1, "2026-03-01T11:29:59.999Z");
  assert.equal(getVehicleState(null, NOW), "offline");
  assert.equal(getVehicleState(atLimit, NOW), "parked");
  assert.equal(getVehicleState(expired, NOW), "offline");
  assert.equal(getVehicleState(expired, NOW, undefined, {
    status: "online", lastUpdate: "2026-03-01T11:59:00.000Z",
  }), "parked");
  assert.equal(getVehicleState(expired, NOW, undefined, {
    status: "offline", lastUpdate: "2026-03-01T11:59:00.000Z",
  }), "offline");
  assert.equal(getVehicleState({ ...expired, deviceTime: "2026-03-01T11:59:00.000Z" }, NOW), "parked");
  assert.equal(getVehicleState({ ...atLimit, speed: 1 }, NOW), "stale");
  assert.equal(getVehicleState(position(1, 1, "2026-03-01T12:00:01.000Z"), NOW), "stale");
});

test("deviceTime is used when fixTime is absent without relaxing engine safety", () => {
  const update = { ...position(1, 1, ""), deviceTime: "2026-03-01T11:59:00.000Z" };
  assert.deepEqual(mergeLatestPositions([], [update]), [update]);
  assert.equal(getVehicleState(update, NOW), "parked");
  assert.equal(getLivePositionStatus(update, NOW), "stale");
});

test("position merge retains every vehicle instead of applying a fleet-wide cap", () => {
  const positions = Array.from({ length: 125 }, (_, index) =>
    position(index + 1, index + 1, "2026-03-01T11:59:00.000Z"),
  );

  assert.equal(mergeLatestPositions([], positions).length, 125);
});

test("position merge discards fixes with invalid timestamps", () => {
  const merged = mergeLatestPositions([], [
    position(1, 1, "not-a-date"),
    position(2, 2, "2026-03-01T11:59:00.000Z"),
  ]);

  assert.deepEqual(merged, [
    position(2, 2, "2026-03-01T11:59:00.000Z"),
  ]);
});

test("coordinates are validated before showing a map marker", () => {
  assert.equal(isValidCoordinates(-25.8, 32.5), true);
  assert.equal(isValidCoordinates(0, 0), true);
  assert.equal(isValidCoordinates(91, 32.5), false);
  assert.equal(isValidCoordinates(-25.8, Number.NaN), false);
});

test("position status matches the engine safety threshold and rejects stale data", () => {
  assert.equal(
    getLivePositionStatus(
      position(1, 1, "2026-03-01T11:59:00.000Z", 0.75),
      NOW,
    ),
    "moving",
  );
  assert.equal(
    getLivePositionStatus(
      {
        ...position(1, 1, "2026-03-01T11:59:00.000Z"),
        attributes: { motion: true },
      },
      NOW,
    ),
    "moving",
  );
  assert.equal(
    getLivePositionStatus(
      position(1, 1, "2026-03-01T11:40:00.000Z"),
      NOW,
    ),
    "stale",
  );
  assert.equal(
    getLivePositionStatus(
      position(1, 1, "2026-03-01T11:59:00.000Z", 0.5),
      NOW,
    ),
    "stationary",
  );
  assert.equal(
    getLivePositionStatus(
      position(1, 1, "2026-03-01T11:59:00.000Z", Number.NaN),
      NOW,
    ),
    "unknown",
  );
  assert.equal(
    getLivePositionStatus(
      position(1, 1, "2026-03-01T12:00:01.000Z"),
      NOW,
    ),
    "stale",
  );
  assert.equal(getLivePositionStatus(null, NOW), "no-data");
});

test("vehicle state distinguishes parked, idle, missing ignition, stale, offline and invalid GPS", () => {
  assert.equal(getVehicleState({
    ...position(1, 1, "2026-03-01T11:59:00.000Z"),
    attributes: { ignition: false },
  }, NOW), "parked");
  assert.equal(getVehicleState({
    ...position(1, 1, "2026-03-01T11:59:00.000Z"),
    attributes: { ignition: true },
  }, NOW), "idle");
  assert.equal(getVehicleState({
    ...position(1, 1, "2026-03-01T11:59:00.000Z"),
    latitude: 91,
  }, NOW), "gps-invalid");
  assert.equal(getVehicleState(
    position(1, 1, "2026-03-01T11:59:00.000Z"),
    NOW,
  ), "parked");
  assert.equal(getVehicleState(
    position(1, 1, "2026-03-01T11:31:00.000Z"),
    NOW,
  ), "parked");
  assert.equal(getVehicleState(
    position(1, 1, "2026-03-01T11:20:00.000Z"),
    NOW,
  ), "offline");
});

test("an online device with an old stationary fix stays parked while GPS freshness remains visible separately", () => {
  const oldStationaryFix = position(1, 1, "2026-03-01T11:40:00.000Z");

  assert.equal(getVehicleState(oldStationaryFix, NOW, undefined, {
    status: "online",
    lastUpdate: "2026-03-01T11:59:00.000Z",
  }), "parked");
  assert.equal(getVehicleState(oldStationaryFix, NOW), "parked");
});

test("missing positions remain offline even when Traccar reports the device online", () => {
  assert.equal(getVehicleState(null, NOW, undefined, {
    status: "online",
    lastUpdate: "2026-03-01T11:59:00.000Z",
  }), "offline");
  assert.equal(getVehicleState(null, NOW, undefined, { status: "offline" }), "offline");
});

test("a fresh stationary GPS fix determines movement state independently of connection status", () => {
  const freshStationaryFix = position(1, 1, "2026-03-01T11:59:00.000Z");

  assert.equal(getVehicleState(freshStationaryFix, NOW, undefined, { status: "offline" }), "parked");
  assert.equal(getVehicleState(freshStationaryFix, NOW, undefined, { status: "online" }), "parked");
});
