import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { Response } from "express";
import {
  addLiveClient,
  broadcastLive,
  invalidateOwnerScopeCache,
  invalidateLiveNonDeveloperClients,
  removeLiveClient,
} from "../src/live.js";

function client() {
  const response = new EventEmitter() as Response;
  const messages: string[] = [];
  let ended = false;
  response.write = ((message: string) => { messages.push(message); return true; }) as Response["write"];
  response.end = (() => { ended = true; return response; }) as Response["end"];
  return { response, messages, get ended() { return ended; } };
}

test("live preserves permissions and limits owner and assigned roles while developer remains global", async () => {
  invalidateOwnerScopeCache();
  const owner = client();
  const manager = client();
  const developer = client();
  const developerWithoutAlerts = client();
  const noAlerts = client();
  const base = { organizationId: "org", effectivePermissions: ["map.view", "vehicles.view", "alerts.view"] };
  addLiveClient(owner.response, { ...base, id: "owner", role: "owner", deviceIds: [10, 11] });
  addLiveClient(manager.response, { ...base, id: "manager", role: "manager", deviceIds: [10] });
  addLiveClient(developer.response, { ...base, id: "dev", role: "developer", deviceIds: [] });
  addLiveClient(developerWithoutAlerts.response, { ...base, id: "dev-no-alerts", role: "developer", deviceIds: [], effectivePermissions: ["map.view"] });
  addLiveClient(noAlerts.response, { ...base, id: "none", role: "owner", deviceIds: [10], effectivePermissions: ["map.view"] });
  try {
    await broadcastLive({
      devices: [{ id: 10 }, { id: 11 }, { id: 20 }],
      positions: [{ deviceId: 10 }, { deviceId: 11 }, { deviceId: 20 }],
      events: [{ deviceId: 10 }, { deviceId: 11 }, { deviceId: 20 }],
    }, async () => [10, 11]);
    const payload = (messages: string[]) => JSON.parse(messages[0].slice(6));
    assert.deepEqual(payload(owner.messages).events, [{ deviceId: 10 }, { deviceId: 11 }]);
    assert.deepEqual(payload(owner.messages).positions, [{ deviceId: 10 }, { deviceId: 11 }]);
    assert.deepEqual(payload(manager.messages).events, [{ deviceId: 10 }]);
    assert.deepEqual(payload(developer.messages).events, [{ deviceId: 10 }, { deviceId: 11 }, { deviceId: 20 }]);
    assert.equal(payload(developerWithoutAlerts.messages).events, undefined);
    assert.equal(payload(noAlerts.messages).events, undefined);
    assert.equal(payload(noAlerts.messages).devices, undefined);
    invalidateLiveNonDeveloperClients();
    assert.equal(owner.ended, true);
    assert.equal(manager.ended, true);
    assert.equal(developer.ended, false);
    assert.deepEqual(JSON.parse(owner.messages[1].slice(6)), { accessChanged: true });
  } finally {
    for (const target of [owner, manager, developer, developerWithoutAlerts, noAlerts]) removeLiveClient(target.response);
  }
});

test("live revalidates owner scope after invalidation and fails closed on lookup failure", async () => {
  invalidateOwnerScopeCache();
  const owner = client();
  addLiveClient(owner.response, {
    id: "owner", role: "owner", organizationId: "org", deviceIds: [10, 11],
    effectivePermissions: ["map.view", "alerts.view"],
  });
  try {
    await broadcastLive({ events: [{ deviceId: 10 }, { deviceId: 11 }, { deviceId: 20 }] }, async () => [10, 20]);
    assert.deepEqual(JSON.parse(owner.messages[0].slice(6)).events, [{ deviceId: 10 }, { deviceId: 20 }]);
    invalidateOwnerScopeCache();
    await broadcastLive({ events: [{ deviceId: 10 }] }, async () => { throw new Error("unavailable"); });
    assert.equal(owner.ended, true);
    assert.equal(owner.messages.length, 1);
  } finally { removeLiveClient(owner.response); }
});

test("live revalidates owner scope on every broadcast", async (t) => {
  invalidateOwnerScopeCache();
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const owner = client();
  addLiveClient(owner.response, {
    id: "owner", role: "owner", organizationId: "org", deviceIds: [],
    effectivePermissions: ["map.view"],
  });
  let calls = 0;
  let ids = [10];
  const lookup = async () => { calls++; return ids; };
  const message = { positions: [{ deviceId: 10 }, { deviceId: 20 }] };
  try {
    await broadcastLive(message, lookup);
    ids = [20];
    now += 9_999;
    await broadcastLive(message, lookup);
    assert.equal(calls, 2);
    assert.deepEqual(JSON.parse(owner.messages[1].slice(6)).positions, [{ deviceId: 20 }]);
    now++;
    await broadcastLive(message, lookup);
    assert.equal(calls, 3);
    assert.deepEqual(JSON.parse(owner.messages[2].slice(6)).positions, [{ deviceId: 20 }]);
    ids = [10];
    invalidateOwnerScopeCache();
    await broadcastLive(message, lookup);
    assert.equal(calls, 4);
    assert.deepEqual(JSON.parse(owner.messages[3].slice(6)).positions, [{ deviceId: 10 }]);
  } finally {
    removeLiveClient(owner.response);
    invalidateOwnerScopeCache();
  }
});

test("live prevents cross-Admin data and rechecks assigned devices after transfer", async () => {
  invalidateOwnerScopeCache();
  const adminA = client();
  const adminB = client();
  const managerA = client();
  const base = { effectivePermissions: ["map.view"] };
  addLiveClient(adminA.response, { ...base, id: "a", role: "owner", organizationId: "a", deviceIds: [] });
  addLiveClient(adminB.response, { ...base, id: "b", role: "owner", organizationId: "b", deviceIds: [] });
  addLiveClient(managerA.response, { ...base, id: "ma", role: "manager", organizationId: "a", deviceIds: [10, 20] });
  let aDevices = [10];
  const lookup = async (organizationId: string) => organizationId === "a" ? aDevices : [20];
  const message = { positions: [{ deviceId: 10 }, { deviceId: 20 }] };
  try {
    await broadcastLive(message, lookup);
    assert.deepEqual(JSON.parse(adminA.messages[0].slice(6)).positions, [{ deviceId: 10 }]);
    assert.deepEqual(JSON.parse(adminB.messages[0].slice(6)).positions, [{ deviceId: 20 }]);
    assert.deepEqual(JSON.parse(managerA.messages[0].slice(6)).positions, [{ deviceId: 10 }]);
    aDevices = [];
    await broadcastLive(message, lookup);
    assert.deepEqual(JSON.parse(managerA.messages[1].slice(6)).positions, []);
  } finally {
    for (const target of [adminA, adminB, managerA]) removeLiveClient(target.response);
    invalidateOwnerScopeCache();
  }
});

test("live shares concurrent lookups and discards a scope invalidated in flight", async () => {
  invalidateOwnerScopeCache();
  const owner = client();
  addLiveClient(owner.response, {
    id: "owner", role: "owner", organizationId: "org", deviceIds: [],
    effectivePermissions: ["map.view"],
  });
  let resolveFirst!: (ids: number[]) => void;
  let calls = 0;
  const lookup = () => {
    calls++;
    return calls === 1
      ? new Promise<number[]>((resolve) => { resolveFirst = resolve; })
      : Promise.resolve([20]);
  };
  const message = { positions: [{ deviceId: 10 }, { deviceId: 20 }] };
  try {
    const first = broadcastLive(message, lookup);
    const second = broadcastLive(message, lookup);
    assert.equal(calls, 1);
    invalidateOwnerScopeCache();
    resolveFirst([10]);
    await Promise.all([first, second]);
    assert.equal(calls, 2);
    assert.equal(owner.messages.length, 2);
    for (const payload of owner.messages) {
      assert.deepEqual(JSON.parse(payload.slice(6)).positions, [{ deviceId: 20 }]);
    }
  } finally {
    removeLiveClient(owner.response);
    invalidateOwnerScopeCache();
  }
});
