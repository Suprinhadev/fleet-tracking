import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:http";
import test from "node:test";
import express, { type RequestHandler } from "express";
import type { PermissionUser } from "../src/permissions.js";
import { createTripReportsRouter } from "../src/trip-reports.js";

const range = {
  from: "2026-12-11T00:00:00Z",
  to: "2026-12-11T10:00:00Z",
};

async function withTripsApi(
  options: {
    user?: PermissionUser;
    getTrips: (params: { deviceId: number; from: string; to: string }) => Promise<unknown[]>;
    onFetchError?: (deviceId: number, error: unknown) => void;
  },
  run: (baseUrl: string) => Promise<void>,
) {
  const user = options.user || { role: "owner", deviceIds: [101, 102, 103] };
  const app = express();
  const authenticate: RequestHandler = (_request, response, next) => {
    response.locals.appUser = user;
    next();
  };
  app.use("/api/reports/trips", createTripReportsRouter({
    authenticate,
    requireTripsPermission: (_request, _response, next) => next(),
    getUser: (response) => response.locals.appUser,
    canViewDevices: async (appUser, deviceIds) =>
      deviceIds.every((deviceId) => appUser.role === "developer" || appUser.deviceIds.includes(deviceId)),
    getPlaybackRangeError: () => null,
    getTrips: options.getTrips,
    onFetchError: options.onFetchError,
  }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    await run(`http://127.0.0.1:${(address as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("single-vehicle trips use the existing report route and return an empty report when there are no trips", async () => {
  const requests: Array<{ deviceId: number; from: string; to: string }> = [];
  await withTripsApi({
    getTrips: async (params) => {
      requests.push(params);
      return [];
    },
  }, async (baseUrl) => {
    const params = new URLSearchParams({ deviceId: "101", ...range });
    const response = await fetch(`${baseUrl}/api/reports/trips?${params}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  });

  assert.deepEqual(requests, [{ deviceId: 101, ...range }]);
});

test("multi-vehicle trips use the batch route and preserve per-device results and failures", async () => {
  const requests: Array<{ deviceId: number; from: string; to: string }> = [];
  const loggedErrors: number[] = [];
  await withTripsApi({
    getTrips: async (params) => {
      requests.push(params);
      if (params.deviceId === 103) throw new Error("Traccar 404");
      if (params.deviceId === 101) return [{ id: 1, deviceId: 101 }];
      return [];
    },
    onFetchError: (deviceId) => loggedErrors.push(deviceId),
  }, async (baseUrl) => {
    const params = new URLSearchParams(range);
    for (const id of [101, 102, 103]) params.append("deviceIds", String(id));
    const response = await fetch(`${baseUrl}/api/reports/trips/batch?${params}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      tripsByDevice: {
        "101": [{ id: 1, deviceId: 101 }],
        "102": [],
      },
      failedDeviceIds: [103],
    });
  });

  assert.deepEqual(requests, [101, 102, 103].map((deviceId) => ({ deviceId, ...range })));
  assert.deepEqual(loggedErrors, [103]);
});

test("batch trips reject a device outside the authenticated user's scope", async () => {
  let tripRequests = 0;
  await withTripsApi({
    user: { role: "owner", deviceIds: [101] },
    getTrips: async () => {
      tripRequests += 1;
      return [];
    },
  }, async (baseUrl) => {
    const params = new URLSearchParams(range);
    params.append("deviceIds", "101");
    params.append("deviceIds", "102");
    const response = await fetch(`${baseUrl}/api/reports/trips/batch?${params}`);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "Acesso negado a um ou mais veículos" });
  });

  assert.equal(tripRequests, 0);
});
