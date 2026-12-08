import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { createReportDeviceGuard } from "../src/device-scope.js";

test("individual reports reject another Admin's vehicle before querying Traccar", async () => {
  const app = express();
  const calls: string[] = [];
  app.use((req, res, next) => {
    const admin = req.header("x-test-admin");
    res.locals.appUser = { role: admin === "developer" ? "developer" : "owner", organizationId: admin };
    next();
  });
  const guard = createReportDeviceGuard(async (user) =>
    user.organizationId === "A" ? [10] : [20]);
  for (const route of ["trips", "route", "stops", "summary"]) {
    app.get(`/api/reports/${route}`, guard, (req, res) => {
      calls.push(`${route}:${req.query.deviceId}`);
      res.json([]);
    });
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const route of ["trips", "route", "stops", "summary"]) {
      assert.equal((await fetch(`${base}/api/reports/${route}`,
        { headers: { "x-test-admin": "A" } })).status, 400);
      for (const [admin, deviceId, expected] of [
        ["A", 10, 200], ["A", 20, 403], ["B", 20, 200], ["B", 10, 403],
      ] as const) {
        const response = await fetch(`${base}/api/reports/${route}?deviceId=${deviceId}`,
          { headers: { "x-test-admin": admin } });
        assert.equal(response.status, expected);
      }
    }
    assert.equal(calls.length, 8);
    assert.equal((await fetch(`${base}/api/reports/trips`,
      { headers: { "x-test-admin": "developer" } })).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
