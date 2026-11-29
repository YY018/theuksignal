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

test("interval posting: every 15 minutes from 07:00 to 23:00 UK, rotating topics, with a daily cap", async () => {
  const { decideIntervalPost } = await import("../src/scheduler.js");
  const at = (iso) => new Date(iso); // November: UK time = UTC
  assert.equal(decideIntervalPost({ now: at("2026-11-29T06:59:00Z") }).due, false);
  assert.equal(decideIntervalPost({ now: at("2026-11-29T23:00:00Z") }).due, false);
  const first = decideIntervalPost({ now: at("2026-11-29T07:02:00Z") });
  assert.equal(first.due, true);
  assert.equal(first.key, "interval-2026-11-29T07:00");
  assert.deepEqual(first.tracks, ["uk_politics", "football", "google_trends", "europe", "celtic", "tech"]);
  // Under 7 minutes after the last post: wait; 7+ minutes: post (publishing lands 2-5 minutes into a run).
  assert.equal(decideIntervalPost({ now: at("2026-11-29T12:06:00Z"), lastPublishedAt: "2026-11-29T12:00:00Z" }).due, false);
  assert.equal(decideIntervalPost({ now: at("2026-11-29T12:07:00Z"), lastPublishedAt: "2026-11-29T12:00:00Z" }).due, true);
  const next = decideIntervalPost({ now: at("2026-11-29T12:13:00Z"), lastPublishedAt: "2026-11-29T12:00:00Z", lastTrack: "europe" });
  assert.equal(next.due, true);
  assert.deepEqual(next.tracks, ["celtic", "tech", "uk_politics", "football", "google_trends", "europe"]);
  assert.match(decideIntervalPost({ now: at("2026-11-29T12:30:00Z"), postedLast24h: 90 }).reason, /daily cap/);
  // British Summer Time: 06:30 UTC is 07:30 in London.
  assert.equal(decideIntervalPost({ now: at("2026-07-01T06:30:00Z") }).due, true);
});

test("an interval run tries topics in rotation order and remembers the one it posted", async () => {
  const settings = new Map();
  const asked = [];
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store: {
      startScheduleSlot() { return true; },
      getScheduleSlot() { return { status: "publishing" }; },
      updateScheduleSlot() {},
      getPostCandidates(track) {
        asked.push(track);
        return track === "football" ? [{ id: "goal" }] : [];
      },
      setStatus() {},
      setPublished() {},
      setSetting(key, value) { settings.set(key, value); },
    },
    assetsDirectory: "unused",
    findSlot: () => ({ key: "interval-x", tracks: ["celtic", "tech", "football", "europe"] }),
    refresh: async () => ({ errors: [] }),
    build: async () => ({ imagePath: "/assets/x.jpg", caption: "c", errors: [] }),
    publish: async () => "media-1",
  });
  const result = await run();
  assert.equal(result.storyId, "goal");
  assert.deepEqual(asked, ["celtic", "tech", "football"]);
  assert.equal(settings.get("lastTrack"), "football");
});

test("an interval run works against the real database (slot record, posting stats, rotation memory)", async (t) => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createStore } = await import("../src/store.js");
  const { decideIntervalPost } = await import("../src/scheduler.js");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "interval-"));
  const store = createStore(path.join(directory, "t.sqlite"));
  t.after(async () => {
    store.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const now = new Date();
  store.saveStory({
    id: "goal", title: "Arsenal win the derby", category: "Football", score: 1, createdAt: now.toISOString(),
    updatedAt: now.toISOString(), caption: "c", imagePath: "",
    sources: [{ kind: "news", topic: "football", publishedAt: now.toISOString(), url: "https://x.example/1" }],
  });
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store,
    assetsDirectory: "unused",
    findSlot: () => decideIntervalPost({ now: new Date("2026-11-29T12:02:00Z"), ...store.postingStats(), lastTrack: "uk_politics" }),
    refresh: async () => ({ errors: [] }),
    build: async () => ({ imagePath: "/assets/x.jpg", caption: "c", errors: [] }),
    publish: async () => "media-1",
  });
  const result = await run();
  assert.equal(result.status, "published");
  assert.equal(result.storyId, "goal");
  assert.equal(store.getSetting("lastTrack"), "football");
  assert.equal(store.postingStats().postedLast24h, 1);
  assert.equal(store.getScheduleSlot("interval-2026-11-29T12:00").track, "football");
});

test("GitHub runs skip live blogs and stories without a 4-6 paragraph description, then post the next story", async () => {
  const statuses = new Map();
  const built = [];
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store: {
      startScheduleSlot() { return true; },
      getScheduleSlot() { return { status: "publishing" }; },
      updateScheduleSlot() {},
      getPostCandidates() {
        return [
          { id: "live", title: "Match – live", sources: [{ url: "https://www.bbc.co.uk/sport/football/live/abc" }] },
          { id: "short", title: "Short story", sources: [{ url: "https://news.example/short" }] },
          { id: "good", title: "Good story", sources: [{ url: "https://news.example/good" }] },
        ];
      },
      setStatus(id, status) { statuses.set(id, status); },
      setPublished(id) { statuses.set(id, "published"); },
    },
    assetsDirectory: "unused",
    findSlot: () => ({ key: "k", track: "football" }),
    refresh: async () => ({ errors: [] }),
    requireLongSummary: true,
    build: async ({ story, requireLongSummary }) => {
      built.push(story.id);
      assert.equal(requireLongSummary, true);
      return story.id === "short"
        ? { storyId: story.id, summaryOk: false, summaryParagraphs: 1, errors: [] }
        : { storyId: story.id, summaryOk: true, summaryParagraphs: 5, imagePath: "/assets/x.jpg", caption: "c", errors: [] };
    },
    publish: async () => "media-1",
  });
  const result = await run();
  assert.equal(result.storyId, "good");
  assert.deepEqual(built, ["short", "good"]); // the live blog is never built
  assert.equal(statuses.get("live"), "skipped");
  assert.equal(statuses.get("short"), "skipped");
  assert.equal(statuses.get("good"), "published");
});

test("when a topic's stories cannot get a description, the run falls back to the next topic", async () => {
  const built = [];
  const settings = new Map();
  const run = createAutoPublisher({
    config: { scheduleTimeZone: "Europe/London" },
    store: {
      startScheduleSlot() { return true; },
      getScheduleSlot() { return { status: "publishing" }; },
      updateScheduleSlot() {},
      getPostCandidates(track) {
        if (track === "google_trends") return [{ id: "t1", title: "tottenham", sources: [] }, { id: "t2", title: "spurs", sources: [] }];
        if (track === "europe") return [{ id: "e1", title: "EU summit", sources: [] }];
        return [];
      },
      setStatus() {},
      setPublished() {},
      setSetting(key, value) { settings.set(key, value); },
    },
    assetsDirectory: "unused",
    findSlot: () => ({ key: "k", track: "google_trends", tracks: ["google_trends", "europe", "celtic"] }),
    refresh: async () => ({ errors: [] }),
    requireLongSummary: true,
    build: async ({ story }) => {
      built.push(story.id);
      return story.id.startsWith("t")
        ? { storyId: story.id, summaryOk: false, summaryParagraphs: 0, errors: [] }
        : { storyId: story.id, summaryOk: true, summaryParagraphs: 5, imagePath: "/assets/x.jpg", caption: "c", errors: [] };
    },
    publish: async () => "media-1",
  });
  const result = await run();
  assert.equal(result.storyId, "e1");
  assert.deepEqual(built, ["t1", "t2", "e1"]);
  assert.equal(settings.get("lastTrack"), "europe");
});
