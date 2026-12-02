import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTripReportCsv,
  normalizeTripReports,
  summarizeTripReports,
} from "../web/lib/trips.js";

test("normalizes Traccar report speeds from knots to km/h", () => {
  const [trip] = normalizeTripReports([{
    deviceId: 7,
    startTime: "2026-03-01T10:00:00Z",
    endTime: "2026-03-01T11:00:00Z",
    distance: 18_520,
    duration: 3_600_000,
    averageSpeed: 10,
    maxSpeed: 20,
  }]);

  assert.equal(trip.valid, true);
  assert.equal(trip.averageSpeedKmh, 18.52);
  assert.equal(trip.maxSpeedKmh, 37.04);
});

test("excludes negative and internally inconsistent reports from totals", () => {
  const trips = normalizeTripReports([
    {
      deviceId: 1,
      startTime: "2026-03-01T10:00:00Z",
      endTime: "2026-03-01T11:00:00Z",
      distance: -2_320,
      duration: 3_600_000,
      averageSpeed: 10,
      maxSpeed: 20,
    },
    {
      deviceId: 1,
      startTime: "2026-03-01T11:00:00Z",
      endTime: "2026-03-01T12:00:00Z",
      distance: 1_000,
      duration: 3_600_000,
      averageSpeed: 20,
      maxSpeed: 10,
    },
  ]);
  const summary = summarizeTripReports(trips);

  assert.deepEqual(trips.map((trip) => trip.valid), [false, false]);
  assert.equal(summary.invalidCount, 2);
  assert.equal(summary.distanceKm, 0);
  assert.equal(summary.averageSpeedKmh, null);
});

test("treats a zero Traccar maximum speed as missing telemetry", () => {
  const [trip] = normalizeTripReports([{
    deviceId: 7,
    startTime: "2026-03-01T10:00:00Z",
    endTime: "2026-03-01T11:00:00Z",
    distance: 18_520,
    duration: 3_600_000,
    averageSpeed: 10,
    maxSpeed: 0,
  }]);

  assert.equal(trip.valid, true);
  assert.equal(trip.maxSpeedKmh, null);
  assert.equal(summarizeTripReports([trip]).maxSpeedKmh, null);
  assert.ok(buildTripReportCsv({
    deviceName: "Veículo 7",
    period: "Hoje",
    trips: [trip],
  }).includes('"Velocidade máxima (km/h)","—"'));
});

test("calculates fleet average speed using total distance and duration", () => {
  const trips = normalizeTripReports([
    {
      deviceId: 1,
      startTime: "2026-03-01T10:00:00Z",
      endTime: "2026-03-01T11:00:00Z",
      distance: 10_000,
      duration: 3_600_000,
      averageSpeed: 5,
      maxSpeed: 10,
    },
    {
      deviceId: 1,
      startTime: "2026-03-01T11:00:00Z",
      endTime: "2026-03-01T11:30:00Z",
      distance: 15_000,
      duration: 1_800_000,
      averageSpeed: 10,
      maxSpeed: 15,
    },
  ]);
  const summary = summarizeTripReports(trips);

  assert.equal(summary.distanceKm, 25);
  assert.ok(Math.abs((summary.averageSpeedKmh ?? 0) - 50 / 3) < 0.001);
  assert.ok(Math.abs((summary.maxSpeedKmh ?? 0) - 27.78) < 0.001);
});

test("deduplicates repeated Traccar trip rows", () => {
  const duplicate = {
    deviceId: 7,
    startTime: "2026-03-01T10:00:00Z",
    endTime: "2026-03-01T11:00:00Z",
    distance: 10_000,
    duration: 3_600_000,
    averageSpeed: 5,
    maxSpeed: 10,
  };

  assert.equal(normalizeTripReports([duplicate, duplicate]).length, 1);
});

test("builds a trip CSV summary, escapes fields, and neutralizes formulas", () => {
  const [trip] = normalizeTripReports([{
    deviceId: 7,
    startTime: "2026-03-01T10:00:00Z",
    endTime: "2026-03-01T11:00:00Z",
    distance: 18_520,
    duration: 3_600_000,
    averageSpeed: 10,
    maxSpeed: 20,
  }]);

  const csv = buildTripReportCsv({
    deviceName: "=HYPERLINK(\"https://example.test\")",
    plate: 'AB, "123"',
    period: "Hoje",
    trips: [trip],
  });

  assert.ok(csv.includes(`"'=HYPERLINK(""https://example.test"")"`));
  assert.ok(csv.includes('"AB, ""123"""'));
  assert.ok(csv.includes('"Viagens válidas",1'));
  assert.ok(csv.includes('"Distância total (km)",18.52'));
  assert.ok(csv.includes("2026-03-01T10:00:00Z"));
});

test("includes selected trip stops in the trip CSV", () => {
  const [trip] = normalizeTripReports([{
    deviceId: 7,
    startTime: "2026-03-01T10:00:00Z",
    endTime: "2026-03-01T11:00:00Z",
    distance: 18_520,
    duration: 3_600_000,
    averageSpeed: 10,
    maxSpeed: 20,
  }]);

  const csv = buildTripReportCsv({
    deviceName: "Veículo 7",
    period: "Hoje",
    trips: [trip],
    selectedTrip: trip,
    stops: [{
      startTime: "2026-03-01T10:30:00Z",
      endTime: "2026-03-01T10:35:00Z",
    }],
  });

  assert.ok(csv.includes('"Paragens da viagem selecionada"'));
  assert.ok(csv.includes('"2026-03-01T10:30:00Z","2026-03-01T10:35:00Z",5'));
});
