import assert from "node:assert/strict";
import test from "node:test";
import { TraccarClient } from "../src/traccar/client.js";

test("postNoContent accepts Traccar's 204 permission response", async () => {
  const originalFetch = globalThis.fetch;
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (_input, init) => {
    requestInit = init;
    return new Response(null, { status: 204 });
  };

  try {
    const client = new TraccarClient("http://traccar.invalid", "", "");
    await client.postNoContent("/api/permissions", {
      deviceId: 12,
      geofenceId: 34,
    });

    assert.equal(requestInit?.method, "POST");
    assert.equal(
      new Headers(requestInit?.headers).get("Content-Type"),
      "application/json",
    );
    assert.equal(
      requestInit?.body,
      JSON.stringify({ deviceId: 12, geofenceId: 34 }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("delete can send a JSON body for permission rollback", async () => {
  const originalFetch = globalThis.fetch;
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (_input, init) => {
    requestInit = init;
    return new Response(null, { status: 204 });
  };

  try {
    const client = new TraccarClient("http://traccar.invalid", "", "");
    const permissions = [{ deviceId: 12, geofenceId: 34 }];
    await client.delete("/api/permissions/bulk", permissions);

    assert.equal(requestInit?.method, "DELETE");
    assert.equal(
      new Headers(requestInit?.headers).get("Content-Type"),
      "application/json",
    );
    assert.equal(requestInit?.body, JSON.stringify(permissions));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
