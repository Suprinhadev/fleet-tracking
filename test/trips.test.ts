import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTripReportCsv,
  normalizeTripReports,
  summarizeTripReports,
} from "../web/lib/trips.js";
import { formatDuration } from "../web/lib/units.js";

test("formats long trip durations without changing short durations", () => {
  assert.equal(formatDuration(9517 * 60_000), "6 d 14 h");
  assert.equal(formatDuration(500 * 60_000), "8 h 20 min");
  assert.equal(formatDuration(10 * 60_000), "10 min");
});

test("CSV distinguishes empty and failed vehicles and escapes spreadsheet formulas", () => {
  const trips = normalizeTripReports([{
    deviceId: 1, startTime: "2026-03-01T10:00:00Z", endTime: "2026-03-01T11:00:00Z",
    distance: 1000, duration: 3600000, averageSpeed: 1, maxSpeed: 2,
  }]);
  const csv = buildTripReportCsv({
    deviceName: '=Viatura "Norte"', plate: "+001", period: "Hoje", trips,
    vehicles: [
      { id: 1, name: '=Viatura "Norte"', plate: "+001" },
      { id: 2, name: "Sem viagens", plate: "002" },
      { id: 3, name: "Falhou", failed: true },
    ],
  });
  assert.match(csv, /"'=Viatura ""Norte""","'\+001",1,0,1,"Disponível"/);
  assert.match(csv, /"Sem viagens","002",0,0,0,"Disponível"/);
  assert.match(csv, /"Falhou","—",,,,"Dados indisponíveis"/);
  assert.match(csv, /totais são parciais/);
  assert.match(csv, /"Veículo","Matrícula","Início \(ISO\)"/);
});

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
  assert.ok(Math.abs(summary.maxSpeedKmh - 27.78) < 0.001);
});
