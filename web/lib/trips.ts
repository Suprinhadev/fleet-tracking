import { knotsToKilometersPerHour } from "./units";

export type TripReport = {
  deviceId: number;
  startTime: string;
  endTime: string;
  distanceMeters: number | null;
  durationMs: number | null;
  averageSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  valid: boolean;
  issue: string | null;
  startPositionId?: number;
  endPositionId?: number;
};

export type ReportRange = { deviceId: number; from: string; to: string };
export type TripsBatchResponse = {
  tripsByDevice: Record<string, unknown[]>;
  failedDeviceIds: number[];
};

export function reportRangeParams(range: ReportRange): URLSearchParams {
  return new URLSearchParams({
    deviceId: String(range.deviceId),
    from: range.from,
    to: range.to,
  });
}

export type TripReportCsvOptions = {
  deviceName: string;
  plate?: string | null;
  vehicles?: Array<{ id: number; name: string; plate?: string | null; failed?: boolean }>;
  period: string;
  trips: TripReport[];
  selectedTrip?: TripReport | null;
  stops?: Array<{
    startTime: string;
    endTime: string;
    duration?: number;
  }>;
};

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function csvCell(value: string | number | null | undefined): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (value === null || value === undefined) return "";

  const text = /^[\s\uFEFF]*[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

function getStopDurationMinutes(stop: {
  startTime: string;
  endTime: string;
  duration?: number;
}): number | null {
  const duration = typeof stop.duration === "number" && Number.isFinite(stop.duration)
    ? stop.duration
    : Date.parse(stop.endTime) - Date.parse(stop.startTime);
  return Number.isFinite(duration) && duration >= 0
    ? Math.round(duration / 60_000)
    : null;
}

export function buildTripReportCsv(options: TripReportCsvOptions): string {
  const summary = summarizeTripReports(options.trips);
  const vehicles = options.vehicles ?? [];
  const vehicleForTrip = (id: number) => vehicles.find((vehicle) => vehicle.id === id);
  const rows: Array<Array<string | number | null | undefined>> = [
    ["Relatório de viagens"],
    ...(vehicles.length > 1 ? [["Veículos", vehicles.length]] : [
      ["Veículo", options.deviceName],
      ["Matrícula", options.plate || "—"],
    ]),
    ["Período", options.period],
    [],
    ["Resumo"],
    ["Viagens válidas", summary.validCount],
    ["Viagens inválidas", summary.invalidCount],
    ["Distância total (km)", Number(summary.distanceKm.toFixed(2))],
    ["Velocidade média (km/h)", summary.averageSpeedKmh === null
      ? "—"
      : Number(summary.averageSpeedKmh.toFixed(1))],
    ["Velocidade máxima (km/h)", summary.maxSpeedKmh === null
      ? "—"
      : Number(summary.maxSpeedKmh.toFixed(1))],
  ];

  if (vehicles.length > 1) {
    rows.push(
      [],
      ["Resumo por veículo"],
      ["Veículo", "Matrícula", "Viagens válidas", "Viagens inválidas", "Distância total (km)", "Estado"],
      ...vehicles.map((vehicle) => {
        const vehicleSummary = summarizeTripReports(options.trips.filter((trip) => trip.deviceId === vehicle.id));
        return [
          vehicle.name, vehicle.plate || "—",
          vehicle.failed ? null : vehicleSummary.validCount,
          vehicle.failed ? null : vehicleSummary.invalidCount,
          vehicle.failed ? null : Number(vehicleSummary.distanceKm.toFixed(2)),
          vehicle.failed ? "Dados indisponíveis" : "Disponível",
        ];
      }),
    );
    if (vehicles.some((vehicle) => vehicle.failed)) {
      rows.push(["Aviso", "Dados incompletos; os totais são parciais."]);
    }
  }

  rows.push(
    [],
    ["Viagens"],
    [
      "Veículo",
      "Matrícula",
      "Início (ISO)",
      "Fim (ISO)",
      "Duração (min)",
      "Distância (km)",
      "Velocidade média (km/h)",
      "Velocidade máxima (km/h)",
      "Estado",
      "Observação",
    ],
    ...options.trips.map((trip) => [
      vehicleForTrip(trip.deviceId)?.name || (vehicles.length > 1 ? `Veículo ${trip.deviceId}` : options.deviceName),
      vehicleForTrip(trip.deviceId)?.plate || (vehicles.length > 1 ? "—" : options.plate || "—"),
      trip.startTime,
      trip.endTime,
      trip.valid && trip.durationMs !== null
        ? Number((trip.durationMs / 60_000).toFixed(1))
        : null,
      trip.valid && trip.distanceMeters !== null
        ? Number((trip.distanceMeters / 1000).toFixed(2))
        : null,
      trip.valid && trip.averageSpeedKmh !== null
        ? Number(trip.averageSpeedKmh.toFixed(1))
        : null,
      trip.valid && trip.maxSpeedKmh !== null
        ? Number(trip.maxSpeedKmh.toFixed(1))
        : null,
      trip.valid ? "Válida" : "Inválida",
      trip.issue,
    ]),
  );

  if (options.selectedTrip) {
    rows.push(
      [],
      ["Paragens da viagem selecionada", options.selectedTrip.startTime],
      ["Veículo", vehicleForTrip(options.selectedTrip.deviceId)?.name || options.deviceName],
      ["Início (ISO)", "Fim (ISO)", "Duração (min)"],
    );
    if (options.stops?.length) {
      rows.push(...options.stops.map((stop) => [
        stop.startTime,
        stop.endTime,
        getStopDurationMinutes(stop),
      ]));
    } else {
      rows.push(["Sem paragens"]);
    }
  }

  return rows
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}

export function normalizeTripReports(value: unknown): TripReport[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Traccar returned an invalid trip report.");
  }

  const uniqueTrips = new Map<string, Record<string, unknown>>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const key = [
      raw.deviceId,
      raw.startTime,
      raw.endTime,
      raw.startPositionId,
      raw.endPositionId,
    ].join("|");
    if (!uniqueTrips.has(key)) uniqueTrips.set(key, raw);
  }

  return Array.from(uniqueTrips.values()).map((raw) => {
    const deviceId = finiteNumber(raw.deviceId);
    const startTime = typeof raw.startTime === "string" ? raw.startTime : "";
    const endTime = typeof raw.endTime === "string" ? raw.endTime : "";
    const distanceMeters = finiteNumber(raw.distance);
    const durationMs = finiteNumber(raw.duration);
    const averageSpeedKnots = finiteNumber(raw.averageSpeed);
    const maxSpeedKnots = finiteNumber(raw.maxSpeed);
    let issue: string | null = null;

    if (deviceId === null || deviceId <= 0 ||
        !Number.isFinite(Date.parse(startTime)) ||
        !Number.isFinite(Date.parse(endTime)) ||
        Date.parse(endTime) <= Date.parse(startTime)) {
      issue = "O relatório contém um veículo ou intervalo de tempo inválido.";
    } else if (distanceMeters === null || durationMs === null) {
      issue = "O relatório contém campos numéricos em falta ou inválidos.";
    } else if (distanceMeters < 0 || durationMs <= 0 ||
        (averageSpeedKnots !== null && averageSpeedKnots < 0) ||
        (maxSpeedKnots !== null && maxSpeedKnots < 0)) {
      issue = "O relatório contém distância, duração ou velocidade negativa.";
    } else if (maxSpeedKnots !== null && maxSpeedKnots > 0 &&
        averageSpeedKnots !== null &&
        maxSpeedKnots + 0.5 < averageSpeedKnots) {
      issue = "A velocidade média excede a velocidade máxima.";
    }

    return {
      deviceId: deviceId ?? 0,
      startTime,
      endTime,
      distanceMeters,
      durationMs,
      averageSpeedKmh: averageSpeedKnots === null
        ? null
        : knotsToKilometersPerHour(averageSpeedKnots),
      maxSpeedKmh: maxSpeedKnots === null || maxSpeedKnots === 0
        ? null
        : knotsToKilometersPerHour(maxSpeedKnots),
      valid: issue === null,
      issue,
      startPositionId: finiteNumber(raw.startPositionId) ?? undefined,
      endPositionId: finiteNumber(raw.endPositionId) ?? undefined,
    };
  });
}

export function summarizeTripReports(trips: TripReport[]) {
  const validTrips = trips.filter((trip) => trip.valid);
  const totalDistanceMeters = validTrips.reduce(
    (total, trip) => total + (trip.distanceMeters ?? 0),
    0,
  );
  const totalDurationMs = validTrips.reduce(
    (total, trip) => total + (trip.durationMs ?? 0),
    0,
  );
  const maxSpeeds = validTrips
    .map((trip) => trip.maxSpeedKmh)
    .filter((speed): speed is number => speed !== null);
  const maxSpeedKmh = maxSpeeds.length
    ? Math.max(...maxSpeeds)
    : null;

  return {
    validCount: validTrips.length,
    invalidCount: trips.length - validTrips.length,
    distanceKm: totalDistanceMeters / 1000,
    durationMs: totalDurationMs,
    averageSpeedKmh: totalDurationMs > 0
      ? totalDistanceMeters * 3600 / totalDurationMs
      : null,
    maxSpeedKmh,
  };
}
