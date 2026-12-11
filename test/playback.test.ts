import assert from "node:assert/strict";
import test from "node:test";
import {
  InvalidPlaybackPayloadError,
  normalizePlaybackPoints,
} from "../web/lib/playback.js";

test("normalizes valid route points in chronological order", () => {
  const points = normalizePlaybackPoints([
    {
      latitude: -25.97,
      longitude: 32.58,
      fixTime: "2026-03-10T10:01:00Z",
      speed: 5,
      course: 90,
    },
    {
      latitude: -25.96,
      longitude: 32.57,
      deviceTime: "2026-03-10T10:00:00Z",
      speed: -1,
      course: null,
    },
  ]);

  assert.deepEqual(points, [
    {
      latitude: -25.96,
      longitude: 32.57,
      fixTime: "2026-03-10T10:00:00Z",
      course: 0,
    },
    {
      latitude: -25.97,
      longitude: 32.58,
      fixTime: "2026-03-10T10:01:00Z",
      speed: 5,
      course: 90,
    },
  ]);
});

test("rejects malformed route payloads and skips invalid points", () => {
  assert.throws(
    () => normalizePlaybackPoints({ positions: [] }),
    InvalidPlaybackPayloadError,
  );
  assert.deepEqual(
    normalizePlaybackPoints([
      { latitude: 91, longitude: 32, fixTime: "2026-03-10T10:00:00Z" },
      { latitude: -25, longitude: 32, fixTime: "not-a-date" },
      { latitude: -25, longitude: 32, fixTime: "2026-03-10T10:00:00Z" },
    ]),
    [
      {
        latitude: -25,
        longitude: 32,
        fixTime: "2026-03-10T10:00:00Z",
        course: 0,
      },
    ],
  );
});
