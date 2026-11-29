import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { feedTopics, similarity, storyTopics } from "./topics.js";

export function createStore(databasePath) {
  fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS stories (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      sources_json TEXT NOT NULL,
      score REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      caption TEXT NOT NULL,
      image_path TEXT NOT NULL,
      instagram_media_id TEXT
    );
    CREATE TABLE IF NOT EXISTS seen_items (
      source_url TEXT PRIMARY KEY,
      story_id TEXT NOT NULL,
      seen_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedule_slots (
      slot_key TEXT PRIMARY KEY,
      track TEXT NOT NULL,
      status TEXT NOT NULL,
      story_id TEXT,
      media_id TEXT,
      error TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  const storyColumns = db.prepare("PRAGMA table_info(stories)").all().map((column) => column.name);
  if (!storyColumns.includes("photo_json")) db.exec("ALTER TABLE stories ADD COLUMN photo_json TEXT");
  if (!storyColumns.includes("prepared_at")) db.exec("ALTER TABLE stories ADD COLUMN prepared_at TEXT");
  if (!storyColumns.includes("published_at")) db.exec("ALTER TABLE stories ADD COLUMN published_at TEXT");
  if (!storyColumns.includes("summary")) db.exec("ALTER TABLE stories ADD COLUMN summary TEXT");
  db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  // Summary format 2 = 3-6 paragraphs. Clear older short summaries once so they are rewritten.
  if (db.prepare("SELECT value FROM settings WHERE key = 'summaryFormat'").get()?.value !== "2") {
    db.exec("UPDATE stories SET summary = NULL WHERE status != 'published'");
    db.exec("INSERT INTO settings (key, value) VALUES ('summaryFormat', '2') ON CONFLICT(key) DO UPDATE SET value = '2'");
  }
  if (!storyColumns.includes("caption_edited")) {
    db.exec("ALTER TABLE stories ADD COLUMN caption_edited INTEGER NOT NULL DEFAULT 0");
  }
  db.exec("UPDATE stories SET status = 'needs_review' WHERE status = 'publishing'");

  const selectStories = db.prepare(
    "SELECT * FROM stories ORDER BY score DESC, updated_at DESC LIMIT ?",
  );
  const selectPublishableStories = db.prepare(
    "SELECT * FROM stories WHERE status IN ('draft', 'approved') ORDER BY score DESC, updated_at DESC",
  );
  const selectRecentStories = db.prepare(
    "SELECT * FROM stories WHERE updated_at >= ? ORDER BY score DESC",
  );
  const insertStory = db.prepare(`
    INSERT INTO stories
      (id, title, category, sources_json, score, created_at, updated_at, status, caption, image_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
  `);
  const updateStory = db.prepare(`
    UPDATE stories
    SET sources_json = ?, score = ?, updated_at = ?
    WHERE id = ?
  `);
  const hasSeen = db.prepare("SELECT story_id FROM seen_items WHERE source_url = ?");
  const markSeen = db.prepare(
    "INSERT OR IGNORE INTO seen_items (source_url, story_id, seen_at) VALUES (?, ?, ?)",
  );
  const selectStory = db.prepare("SELECT * FROM stories WHERE id = ?");
  const setStatus = db.prepare("UPDATE stories SET status = ? WHERE id = ?");
  const setCaption = db.prepare("UPDATE stories SET caption = ?, caption_edited = 1 WHERE id = ?");
  const setGeneratedCaption = db.prepare("UPDATE stories SET caption = ? WHERE id = ? AND caption_edited = 0");
  const setImagePath = db.prepare("UPDATE stories SET image_path = ? WHERE id = ?");
  const setPrepared = db.prepare("UPDATE stories SET prepared_at = ? WHERE id = ?");
  const setSummary = db.prepare("UPDATE stories SET summary = ? WHERE id = ?");
  const selectSetting = db.prepare("SELECT value FROM settings WHERE key = ?");
  const upsertSetting = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const setPhoto = db.prepare("UPDATE stories SET photo_json = ? WHERE id = ?");
  const setPublished = db.prepare(
    "UPDATE stories SET status = 'published', instagram_media_id = ?, published_at = ? WHERE id = ?",
  );
  const selectPublished = db.prepare(
    "SELECT * FROM stories WHERE status = 'published' ORDER BY COALESCE(published_at, updated_at) DESC LIMIT ?",
  );
  const selectScheduleSlot = db.prepare("SELECT * FROM schedule_slots WHERE slot_key = ?");
  const insertScheduleSlot = db.prepare(`
    INSERT OR IGNORE INTO schedule_slots (slot_key, track, status, updated_at)
    VALUES (?, ?, 'running', ?)
  `);
  const restartWaitingSlot = db.prepare(`
    UPDATE schedule_slots
    SET status = 'running', error = NULL, updated_at = ?
    WHERE slot_key = ? AND status = 'waiting'
  `);
  const updateScheduleSlot = db.prepare(`
    UPDATE schedule_slots
    SET status = ?, story_id = ?, media_id = ?, error = ?, updated_at = ?
    WHERE slot_key = ?
  `);

  function parse(row) {
    if (!row) return null;
    return {
      ...row,
      sources: JSON.parse(row.sources_json),
      photo: row.photo_json ? JSON.parse(row.photo_json) : null,
    };
  }

  function isFreshSource(source, now, maxAgeHours) {
    const age = now - new Date(source.publishedAt).getTime();
    return age >= -60_000 && age <= maxAgeHours * 3_600_000;
  }

  function getPublishCandidate(track, maxAgeHours = 36) {
    const now = Date.now();
    return selectPublishableStories.all().map(parse).find((story) => {
      if (track === "x_tech" && story.category !== "Technology") return false;
      const sourceKind = track === "x_tech" ? "x" : "google_trends";
      return story.sources.some((source) =>
        source.kind === sourceKind && isFreshSource(source, now, maxAgeHours));
    }) ?? null;
  }

  /**
   * Picks up to `limit` unpublished, fresh stories for a posting slot, best score first.
   * - google_trends: Google Trends stories for the chosen `region` first, then any fresh story.
   * - tech: stories with an X source first, then other technology stories.
   * - celtic: Scotland & Ireland stories first, then UK culture/festival stories.
   * - uk_politics, football, europe: only stories on that topic.
   * Google Trends items from other countries never count, so switching country takes effect immediately.
   */
  function getPostCandidates(track, limit = 10, { maxAgeHours = 36, region } = {}) {
    const topic = track === "x_tech" ? "tech" : track;
    const now = Date.now();
    const usable = (source) => isFreshSource(source, now, maxAgeHours) &&
      !(source.kind === "google_trends" && region && source.region && source.region !== region);
    const fresh = selectPublishableStories.all().map(parse).filter((story) => story.sources.some(usable));
    const hasSource = (story, kind) => story.sources.some((source) => source.kind === kind && usable(source));
    const withTopics = fresh.map((story) => ({ story, topics: storyTopics(story) }));
    const pick = (test) => withTopics.filter((entry) => test(entry)).map((entry) => entry.story);

    // Stories from the topic's own feeds rank before stories that only mention the topic.
    const byFeedThenKeyword = (name) => [
      ...pick(({ story }) => feedTopics(story).has(name)),
      ...pick(({ topics }) => topics.has(name)),
    ];
    let ordered;
    if (topic === "google_trends") {
      ordered = [...pick(({ story }) => hasSource(story, "google_trends")), ...fresh];
    } else if (topic === "tech") {
      ordered = [...pick(({ story, topics }) => topics.has("tech") && hasSource(story, "x")), ...byFeedThenKeyword("tech")];
    } else if (topic === "celtic") {
      ordered = [...byFeedThenKeyword("celtic"), ...byFeedThenKeyword("culture")];
    } else {
      ordered = byFeedThenKeyword(topic);
    }

    // Skip near-duplicates (e.g. the same news from two outlets that wasn't grouped at refresh time).
    const chosen = [];
    for (const story of ordered) {
      if (chosen.length >= limit) break;
      if (!chosen.some((other) => other.id === story.id || similarity(other.title, story.title) >= 0.3)) {
        chosen.push(story);
      }
    }
    return chosen;
  }

  return {
    list(limit = 40) {
      return selectStories.all(limit).map(parse);
    },
    recentStories(days = 30) {
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      return selectRecentStories.all(since).map(parse);
    },
    get(id) {
      return parse(selectStory.get(id));
    },
    getPublishCandidate,
    getPostCandidates,
    getScheduleSlot(key) {
      return selectScheduleSlot.get(key) ?? null;
    },
    startScheduleSlot(key, track, updatedAt) {
      const current = selectScheduleSlot.get(key);
      if (current) {
        if (current.status !== "waiting") return false;
        return restartWaitingSlot.run(updatedAt, key).changes === 1;
      }
      insertScheduleSlot.run(key, track, updatedAt);
      return selectScheduleSlot.get(key)?.status === "running";
    },
    updateScheduleSlot(key, { status, storyId = null, mediaId = null, error = null }, updatedAt) {
      updateScheduleSlot.run(status, storyId, mediaId, error, updatedAt, key);
    },
    hasSeen(url) {
      return hasSeen.get(url);
    },
    saveStory(story) {
      const current = selectStory.get(story.id);
      if (current) {
        updateStory.run(
          JSON.stringify(story.sources),
          story.score,
          story.updatedAt,
          story.id,
        );
      } else {
        insertStory.run(
          story.id,
          story.title,
          story.category,
          JSON.stringify(story.sources),
          story.score,
          story.createdAt,
          story.updatedAt,
          story.caption,
          story.imagePath,
        );
      }
    },
    markSeen(url, storyId, seenAt) {
      markSeen.run(url, storyId, seenAt);
    },
    setStatus(id, status) {
      setStatus.run(status, id);
    },
    setCaption(id, caption) {
      setCaption.run(caption, id);
    },
    getSetting(key) {
      return selectSetting.get(key)?.value ?? null;
    },
    setSetting(key, value) {
      upsertSetting.run(key, String(value));
    },
    setGeneratedCaption(id, caption) {
      setGeneratedCaption.run(caption, id);
    },
    setSummary(id, summary) {
      setSummary.run(summary, id);
    },
    markPrepared(id, preparedAt) {
      setPrepared.run(preparedAt, id);
    },
    setImagePath(id, imagePath) {
      setImagePath.run(imagePath, id);
    },
    setPhoto(id, photo) {
      setPhoto.run(photo ? JSON.stringify(photo) : null, id);
    },
    setPublished(id, mediaId, publishedAt = new Date().toISOString()) {
      setPublished.run(mediaId, publishedAt, id);
    },
    postingStats(now = new Date()) {
      const since = new Date(now.getTime() - 86_400_000).toISOString();
      return {
        lastPublishedAt: db.prepare("SELECT MAX(published_at) value FROM stories WHERE status = 'published'").get().value,
        postedLast24h: db.prepare("SELECT COUNT(*) n FROM stories WHERE status = 'published' AND published_at >= ?").get(since).n,
      };
    },
    listPublished(limit = 30) {
      return selectPublished.all(limit).map(parse);
    },
    close() {
      db.close();
    },
  };
}
