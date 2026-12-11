import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:http";
import test from "node:test";
import express, { type RequestHandler } from "express";
import { createOwnProfileRouter, type OwnProfile } from "../src/own-profile.js";

const developerProfile: OwnProfile = {
  id: "developer-1",
  userId: "developer-1",
  email: "developer@example.test",
  displayName: "Developer",
  role: "developer",
  organizationId: null,
  organizationName: null,
  contact: null,
  whatsapp: null,
  emailVerificationRequired: false,
};

test("authenticated developers can load their own safe profile without an organization", async (t) => {
  const app = express();
  let profileLoads = 0;
  const authenticate: RequestHandler = (request, response, next) => {
    if (request.header("authorization") !== "Bearer test-token") {
      return response.sendStatus(401);
    }
    profileLoads += 1;
    next();
  };
  app.use("/api/access/me/profile", createOwnProfileRouter({
    authenticate,
    loadProfile: async () => developerProfile,
  }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${(address as AddressInfo).port}/api/access/me/profile`;
  assert.equal((await fetch(url)).status, 401);

  const response = await fetch(url, {
    headers: { authorization: "Bearer test-token" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), developerProfile);
  assert.equal(profileLoads, 1);
});
