import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { persistVehicleMetadata } from "../src/vehicle-creation.js";

test("metadata failure reports the created Traccar device without reporting success", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  const app = express();
  let auditCalls = 0;
  app.post("/api/devices", async (_req, res) => {
    const traccarDeviceId = 123;
    const saved = await persistVehicleMetadata(res, traccarDeviceId, async () => {
      throw { code: "23505", message: "private database detail" };
    });
    if (!saved) return;
    auditCalls++;
    res.status(201).json({ id: traccarDeviceId });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/devices`, { method: "POST" });
    assert.equal(response.status, 502);
    const body = await response.json() as { error: string; traccarDeviceId: number };
    assert.equal(body.traccarDeviceId, 123);
    assert.match(body.error, /criado no Traccar.*metadados/);
    assert.doesNotMatch(JSON.stringify(body), /private database detail/);
    assert.equal(auditCalls, 0);
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes("23505"));
    assert.doesNotMatch(JSON.stringify(logs), /private database detail/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));
  }
});
