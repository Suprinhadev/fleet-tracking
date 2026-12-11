import assert from "node:assert/strict";
import test from "node:test";
import { mergeDeviceUpdates } from "../web/lib/device-updates.js";

type Device = {
  id: number;
  name: string;
  status?: string;
  plate?: string | null;
  speedLimitKmh?: number | null;
};

test("live device updates preserve Supabase metadata omitted by Traccar", () => {
  const current: Device[] = [{
    id: 21,
    name: "Viatura Norte",
    status: "offline",
    plate: "AB-123-CD",
    speedLimitKmh: 85,
  }];
  const liveUpdate: Device[] = [{
    id: 21,
    name: "Viatura Norte",
    status: "online",
  }];

  assert.deepEqual(mergeDeviceUpdates(current, liveUpdate), [{
    id: 21,
    name: "Viatura Norte",
    status: "online",
    plate: "AB-123-CD",
    speedLimitKmh: 85,
  }]);
});

test("live device updates add new devices without changing existing order", () => {
  const first: Device = { id: 1, name: "Primeiro" };
  const second: Device = { id: 2, name: "Segundo" };

  assert.deepEqual(
    mergeDeviceUpdates([first], [second]),
    [first, second],
  );
});
