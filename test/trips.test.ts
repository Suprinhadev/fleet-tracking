import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTripReportCsv,
  filterTripReports,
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

test("filters fleet trips by visible vehicle, user assignment, and vehicle search", () => {
  const trips = normalizeTripReports([
    {
      deviceId: 7,
      startTime: "2026-03-01T10:00:00Z",
      endTime: "2026-03-01T11:00:00Z",
      distance: 10_000,
      duration: 3_600_000,
    },
    {
      deviceId: 8,
      startTime: "2026-03-02T10:00:00Z",
      endTime: "2026-03-02T11:00:00Z",
      distance: 10_000,
      duration: 3_600_000,
    },
    {
      deviceId: 9,
      startTime: "2026-03-03T10:00:00Z",
      endTime: "2026-03-03T11:00:00Z",
      distance: 10_000,
      duration: 3_600_000,
    },
  ]);
  const devices = [
    { id: 7, name: "Paulo", plate: "AKT 485 MP" },
    { id: 8, name: "Mário", plate: "ABC 123 MP" },
  ];

  assert.deepEqual(
    filterTripReports(trips, devices, {
      search: "akt",
      deviceIds: [7, 8],
    }).map((trip) => trip.deviceId),
    [7],
  );
  assert.deepEqual(
    filterTripReports(trips, devices, { deviceIds: [8] })
      .map((trip) => trip.deviceId),
    [8],
  );
  assert.deepEqual(
    filterTripReports(trips, devices).map((trip) => trip.deviceId),
    [8, 7],
  );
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

test("includes vehicle identity in each row of a fleet trip CSV", () => {
  const [trip] = normalizeTripReports([{
    deviceId: 7,
    startTime: "2026-03-01T10:00:00Z",
    endTime: "2026-03-01T11:00:00Z",
    distance: 18_520,
    duration: 3_600_000,
  }]);

  const csv = buildTripReportCsv({
    deviceName: "Todos os veículos",
    period: "Últimos 7 dias",
    trips: [trip],
    devicesById: new Map([[7, { id: 7, name: "Paulo", plate: "AKT 485 MP" }]]),
  });

  assert.ok(csv.includes('"Veículo","Matrícula"'));
  assert.ok(csv.includes('"Paulo","AKT 485 MP"'));
});
