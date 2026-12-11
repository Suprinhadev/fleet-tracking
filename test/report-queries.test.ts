import assert from "node:assert/strict";
import test from "node:test";
import {
  auditQuerySchema,
  positionQuerySchema,
  reportRangeQuerySchema,
  summaryQuerySchema,
} from "../src/report-queries.js";

test("accepts ISO report ranges with UTC or explicit timezone offsets", () => {
  const parsed = reportRangeQuerySchema.safeParse({
    deviceId: "7",
    from: "2026-11-24T00:00:00+02:00",
    to: "2026-11-24T23:59:59+02:00",
  });

  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.deviceId, 7);
  assert.equal(positionQuerySchema.safeParse({}).success, true);
});

test("rejects malformed or timezone-free report timestamps", () => {
  assert.equal(
    reportRangeQuerySchema.safeParse({
      deviceId: "7",
      from: "2026-11-24T00:00:00",
      to: "2026-11-24T23:59:59Z",
    }).success,
    false,
  );
});

test("rejects negative device IDs and malformed position query values", () => {
  const validRange = {
    from: "2026-11-24T00:00:00Z",
    to: "2026-11-24T23:59:59Z",
  };

  assert.equal(
    reportRangeQuerySchema.safeParse({ ...validRange, deviceId: "-7" }).success,
    false,
  );
  assert.equal(positionQuerySchema.safeParse({ deviceId: "-7" }).success, false);
  assert.equal(
    positionQuerySchema.safeParse({
      from: "invalid",
      to: "",
    }).success,
    false,
  );
});

test("parses the summary daily query as an explicit boolean", () => {
  const parsedFalse = summaryQuerySchema.safeParse({
    deviceId: "7",
    from: "2026-11-24T00:00:00Z",
    to: "2026-11-24T23:59:59Z",
    daily: "false",
  });
  const parsedTrue = summaryQuerySchema.safeParse({
    deviceId: "7",
    from: "2026-11-24T00:00:00Z",
    to: "2026-11-24T23:59:59Z",
    daily: "true",
  });

  assert.equal(parsedFalse.success && parsedFalse.data.daily, false);
  assert.equal(parsedTrue.success && parsedTrue.data.daily, true);
});

test("validates audit date filters and bounded server pagination", () => {
  const userId = "00000000-0000-4000-8000-000000000021";
  const parsed = auditQuerySchema.safeParse({
    from: "2026-11-24T00:00:00+02:00",
    to: "2026-11-25T00:00:00+02:00",
    page: "2",
    pageSize: "25",
    entity: "vehicle",
    userId,
  });

  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.page, 2);
    assert.equal(parsed.data.pageSize, 25);
    assert.equal(parsed.data.entity, "vehicle");
  }
  assert.equal(auditQuerySchema.safeParse({ userId }).success, true);
  assert.equal(auditQuerySchema.safeParse({ userId: "not-an-id" }).success, false);
  assert.equal(auditQuerySchema.safeParse({ page: "0" }).success, false);
  assert.equal(auditQuerySchema.safeParse({ pageSize: "101" }).success, false);
  assert.equal(auditQuerySchema.safeParse({
    entity: "vehicle",
    entityId: "27",
  }).success, true);
  assert.equal(auditQuerySchema.safeParse({
    entity: "user",
    entityId: "27",
  }).success, false);
  assert.equal(auditQuerySchema.safeParse({
    entity: "vehicle",
    entityId: "0",
  }).success, false);
  assert.equal(auditQuerySchema.safeParse({
    from: "2026-11-25T00:00:00Z",
    to: "2026-11-24T00:00:00Z",
  }).success, false);
});
