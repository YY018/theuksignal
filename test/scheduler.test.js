import test from "node:test";
import assert from "node:assert/strict";
import { createAutoPublisher, getCurrentSlot, SCHEDULE_CRON } from "../src/scheduler.js";

test("six daily UK slots, one topic each, and no slot in other hours", () => {
  const at = (iso) => new Date(iso);
  // November: UK time equals UTC.
  assert.equal(getCurrentSlot(at("2026-11-29T08:00:00Z")).track, "uk_politics");
  assert.equal(getCurrentSlot(at("2026-11-29T10:00:00Z")).track, "football");
  assert.equal(getCurrentSlot(at("2026-11-29T12:00:00Z")).track, "google_trends");
  assert.equal(getCurrentSlot(at("2026-11-29T14:00:00Z")).track, "europe");
  assert.equal(getCurrentSlot(at("2026-11-29T17:00:00Z")).track, "celtic");
  assert.equal(getCurrentSlot(at("2026-11-29T20:00:00Z")).track, "tech");
  assert.equal(getCurrentSlot(at("2026-11-29T03:00:00Z")), null);
  // July: British Summer Time, 08:00 in London is 07:00 UTC.
  assert.equal(getCurrentSlot(at("2026-07-01T07:00:00Z")).key, "2026-07-01-08");
  assert.equal(SCHEDULE_CRON, "0 8,10,12,14,17,20 * * *");
});

test("publishes one post only once for a schedule slot", async () => {
  const slots = new Map();
  const statuses = new Map();
  const publishedCalls = [];
  const store = {
    startScheduleSlot(key, track, updatedAt) {
      if (slots.has(key) && slots.get(key).status !== "waiting") return false;
      slots.set(key, { track, status: "running", updatedAt });
      return true;
    },
    getScheduleSlot(key) {
      return slots.get(key);
    },
    updateScheduleSlot(key, state) {
      slots.set(key, { ...slots.get(key), ...state });
    },
    getPostCandidates(track) {
      return track === "uk_politics" ? [{ id: "fresh-tech" }] : [];
    },
    setStatus(id, status) {
      statuses.set(id, status);
    },
    setPublished(id) {
      statuses.set(id, "published");
    },
  };
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store,
    assetsDirectory: "unused",
    now: () => new Date("2026-11-29T08:00:00Z"),
    refresh: async () => ({ errors: [] }),
    build: async ({ story }) => ({ imagePath: `/assets/${story.id}.jpg`, caption: "caption", errors: [] }),
    publish: async ({ imagePath }) => {
      publishedCalls.push(imagePath);
      return "media-123";
    },
  });

  assert.equal((await run()).status, "published");
  assert.equal((await run()).status, "already_attempted");
  assert.deepEqual(publishedCalls, ["/assets/fresh-tech.jpg"]);
  assert.equal(statuses.get("fresh-tech"), "published");
  assert.equal(slots.get("2026-11-29-08").status, "published");
});

test("waits when no fresh story is available", async () => {
  const slots = new Map();
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store: {
      startScheduleSlot(key) { slots.set(key, { status: "running" }); return true; },
      getScheduleSlot(key) { return slots.get(key); },
      updateScheduleSlot(key, state) { slots.set(key, { ...slots.get(key), ...state }); },
      getPostCandidates() { return []; },
    },
    assetsDirectory: "unused",
    now: () => new Date("2026-11-29T10:00:00Z"),
    refresh: async () => ({ errors: [] }),
    build: async () => { throw new Error("should not build"); },
    publish: async () => { throw new Error("should not publish"); },
  });
  assert.equal((await run()).status, "waiting");
});

test("a scheduled slot prefers a story that was already prepared", async () => {
  const built = [];
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store: {
      startScheduleSlot() { return true; },
      getScheduleSlot() { return { status: "publishing" }; },
      updateScheduleSlot() {},
      getPostCandidates() { return [{ id: "top" }, { id: "ready", prepared_at: "2026-11-29T07:00:00Z" }]; },
      setStatus() {},
      setPublished() {},
    },
    assetsDirectory: "unused",
    now: () => new Date("2026-11-29T08:00:00Z"),
    refresh: async () => ({ errors: [] }),
    build: async ({ story, useAgent }) => {
      built.push({ id: story.id, useAgent });
      return { imagePath: "/assets/x.jpg", caption: "c", errors: [] };
    },
    publish: async () => "media-1",
  });
  assert.equal((await run()).storyId, "ready");
  assert.deepEqual(built, [{ id: "ready", useAgent: false }]);
});
