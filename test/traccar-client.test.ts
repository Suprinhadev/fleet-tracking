import assert from "node:assert/strict";
import test from "node:test";
import { TraccarClient } from "../src/traccar/client.js";

test("postNoContent accepts Traccar's 204 response and sends permission JSON", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(null, { status: 204 });
  };

  try {
    const client = new TraccarClient("http://traccar.test", "api-user", "api-password");
    await client.postNoContent("/api/permissions", {
      deviceId: 12,
      geofenceId: 34,
    });

    assert.equal(requestUrl, "http://traccar.test/api/permissions");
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

test("postNoContent reports Traccar errors", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Invalid permission", { status: 400 });

  try {
    const client = new TraccarClient("http://traccar.test", "api-user", "api-password");
    await assert.rejects(
      client.postNoContent("/api/permissions/bulk", []),
      /Traccar 400: Invalid permission/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
