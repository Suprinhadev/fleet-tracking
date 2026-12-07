import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { Response } from "express";
import {
  addLiveClient,
  broadcastLive,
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

test("live revalidates owner scope after vehicle reassignment and fails closed on lookup failure", async () => {
  const owner = client();
  addLiveClient(owner.response, {
    id: "owner", role: "owner", organizationId: "org", deviceIds: [10, 11],
    effectivePermissions: ["map.view", "alerts.view"],
  });
  try {
    await broadcastLive({ events: [{ deviceId: 10 }, { deviceId: 11 }, { deviceId: 20 }] }, async () => [10, 20]);
    assert.deepEqual(JSON.parse(owner.messages[0].slice(6)).events, [{ deviceId: 10 }, { deviceId: 20 }]);
    await broadcastLive({ events: [{ deviceId: 10 }] }, async () => { throw new Error("unavailable"); });
    assert.equal(owner.ended, true);
    assert.equal(owner.messages.length, 1);
  } finally { removeLiveClient(owner.response); }
});
