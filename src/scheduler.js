import { publishPost } from "./instagram.js";
import { buildPost } from "./post.js";
import { refreshTrends } from "./pipeline.js";

// Six posts a day (UK local time by default), one topic each.
export const SLOTS = [
  { hour: 8, track: "uk_politics" },
  { hour: 10, track: "football" },
  { hour: 12, track: "google_trends" },
  { hour: 14, track: "europe" },
  { hour: 17, track: "celtic" },
  { hour: 20, track: "tech" },
];
export const SCHEDULE_CRON = `0 ${SLOTS.map((slot) => slot.hour).join(",")} * * *`;

/** The posting slot for this hour in `timeZone`, or null when no post is due this hour. */
export function getCurrentSlot(date, timeZone = "Europe/London") {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const hour = Number(values.hour);
  const slot = SLOTS.find((candidate) => candidate.hour === hour);
  if (!slot) return null;
  return {
    key: `${values.year}-${values.month}-${values.day}-${String(hour).padStart(2, "0")}`,
    hour,
    track: slot.track,
    timeZone,
  };
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

/**
 * The most recent slot whose time (in `timeZone`) was at most `graceMinutes` ago, or null. Used where
 * runs can start late (GitHub Actions schedules are often delayed), unlike getCurrentSlot's exact hour.
 */
export function findDueSlot(date, timeZone = "Europe/London", graceMinutes = 90) {
  const values = zonedParts(date, timeZone);
  const minutesNow = Number(values.hour) * 60 + Number(values.minute);
  const due = SLOTS
    .map((slot) => ({ slot, late: minutesNow - slot.hour * 60 }))
    .filter(({ late }) => late >= 0 && late <= graceMinutes)
    .sort((a, b) => a.late - b.late)[0];
  if (!due) return null;
  return {
    key: `${values.year}-${values.month}-${values.day}-${String(due.slot.hour).padStart(2, "0")}`,
    hour: due.slot.hour,
    track: due.slot.track,
    timeZone,
    minutesLate: due.late,
  };
}

// Topic order for interval posting (same order as the daily slots).
export const TRACK_ROTATION = SLOTS.map((slot) => slot.track);

/**
 * Interval posting ("every N minutes during active hours"), used by GitHub Actions. Returns
 * { due: false, reason } or { due: true, key, tracks } where `tracks` is the topic rotation starting
 * after the last posted topic (the run tries them in order until one has a fresh story).
 */
export function decideIntervalPost({
  now, timeZone = "Europe/London", lastPublishedAt = null, lastTrack = null, postedLast24h = 0,
  // The gap is measured from the last *publish*, which happens 2-5 minutes into a run, and triggers arrive up
  // to a minute late, so a trigger 15 minutes after the previous one can see only ~9 minutes. Posting when
  // 7+ minutes have passed keeps every trigger due while still preventing two posts minutes apart.
  intervalMinutes = 15, toleranceMinutes = 8, startHour = 7, endHour = 23, dailyCap = 90,
}) {
  const values = zonedParts(now, timeZone);
  const hour = Number(values.hour);
  if (hour < startHour || hour >= endHour) {
    return { due: false, reason: `outside posting hours (${startHour}:00-${endHour}:00 ${timeZone})` };
  }
  if (postedLast24h >= dailyCap) return { due: false, reason: `daily cap reached (${postedLast24h}/${dailyCap})` };
  if (lastPublishedAt) {
    const minutesSince = (now.getTime() - new Date(lastPublishedAt).getTime()) / 60_000;
    if (minutesSince < intervalMinutes - toleranceMinutes) {
      return { due: false, reason: `last post was ${minutesSince.toFixed(0)} minutes ago` };
    }
  }
  const quarter = String(Math.floor(Number(values.minute) / 15) * 15).padStart(2, "0");
  const start = (TRACK_ROTATION.indexOf(lastTrack) + 1) % TRACK_ROTATION.length;
  const tracks = [...TRACK_ROTATION.slice(start), ...TRACK_ROTATION.slice(0, start)];
  return {
    due: true,
    key: `interval-${values.year}-${values.month}-${values.day}T${values.hour}:${quarter}`,
    track: tracks[0], // recorded with the slot; replaced by the topic actually posted
    tracks,
    timeZone,
  };
}

export function createAutoPublisher({
  config,
  store,
  assetsDirectory,
  refresh = refreshTrends,
  build = buildPost,
  publish = publishPost,
  now = () => new Date(),
  findSlot = getCurrentSlot,
  useAgent = false,
  beforePublish = null, // e.g. upload the image somewhere public before Instagram fetches it
  requireLongSummary = false, // only post stories with a 4-6 paragraph description
  maxStoryAttempts = 6,
  storyTimeBudgetMs = 10 * 60_000, // stop trying more stories after this long
}) {
  return async function runCurrentSlot() {
    const currentTime = now();
    const slot = findSlot(currentTime, config.scheduleTimeZone);
    if (!slot) return { status: "no_slot" };
    const timestamp = currentTime.toISOString();
    if (!store.startScheduleSlot(slot.key, slot.track, timestamp)) {
      return { status: "already_attempted", slot };
    }

    try {
      const refreshResult = await refresh({ config, store, assetsDirectory });
      for (const error of refreshResult.errors) console.error(error);
      // Prefer a story whose post was already prepared in the background, so the post goes out on time.
      // An interval slot lists several topics (rotation); the first topic with a fresh story is used.
      // Candidate stories, topic by topic in rotation order. Live blogs are never posted (they cannot be
      // summarised reliably).
      const isLiveBlog = (story) => (story.sources || []).some((source) => /\/live\//.test(source.url || ""));
      // Up to 3 stories per topic, topics in rotation order (prepared stories first within a topic). With
      // requireLongSummary, later topics are fallbacks when a topic's stories cannot get a description.
      const candidates = [];
      const seen = new Set();
      for (const track of slot.tracks ?? [slot.track]) {
        const found = store.getPostCandidates(track, 6, { region: config.googleTrends?.region });
        for (const story of found.filter(isLiveBlog)) store.setStatus(story.id, "skipped");
        const usable = found.filter((story) => !isLiveBlog(story) && !seen.has(story.id)).slice(0, 3);
        const ordered = [...usable.filter((story) => story.prepared_at), ...usable.filter((story) => !story.prepared_at)];
        for (const story of ordered) {
          seen.add(story.id);
          candidates.push({ story, track });
        }
        if (!requireLongSummary && candidates.length) break;
      }
      let story = candidates[0]?.story;
      if (!story) {
        const detail = refreshResult.errors.join("; ") || "No fresh story was available for this source.";
        store.updateScheduleSlot(slot.key, { status: "waiting", error: detail }, now().toISOString());
        console.warn(`No eligible ${slot.track} story for schedule slot ${slot.key}. ${detail}`);
        return { status: "waiting", slot, errors: refreshResult.errors };
      }

      // With requireLongSummary (GitHub runs), a story whose 4-6 paragraph description cannot be written is
      // skipped and the next candidate is tried: up to maxStoryAttempts stories, within storyTimeBudgetMs,
      // so the run finishes before the next 15-minute trigger.
      let post = null;
      const deadline = now().getTime() + storyTimeBudgetMs;
      for (const { story: candidate, track } of candidates.slice(0, requireLongSummary ? maxStoryAttempts : 1)) {
        if (post === null && candidate !== candidates[0].story && now().getTime() > deadline) break;
        story = candidate;
        slot.track = track;
        store.setStatus(story.id, "publishing");
        store.updateScheduleSlot(slot.key, { status: "publishing", storyId: story.id }, now().toISOString());
        try {
          post = await build({ story, config, store, assetsDirectory, useAgent, requireLongSummary });
        } catch (error) {
          store.setStatus(story.id, "needs_review");
          throw error;
        }
        if (!requireLongSummary || post.summaryOk !== false) break;
        console.warn(`Skipping "${story.title}": only ${post.summaryParagraphs} good paragraph(s), at least 4 needed.`);
        store.setStatus(story.id, "skipped");
        post = null;
      }
      if (!post) {
        store.updateScheduleSlot(slot.key, { status: "waiting", error: "No story got a 4-6 paragraph description." }, now().toISOString());
        return { status: "waiting", slot, errors: ["No story got a 4-6 paragraph description."] };
      }
      try {
        if (beforePublish) await beforePublish(post);
        for (const error of post.errors) console.warn(error);
        const mediaId = await publish({ imagePath: post.imagePath, caption: post.caption, config });
        store.setPublished(story.id, mediaId);
        store.setSetting?.("lastTrack", slot.track);
        store.updateScheduleSlot(slot.key, {
          status: "published",
          storyId: story.id,
          mediaId,
        }, now().toISOString());
        console.log(`Published ${slot.track} story ${story.id} in slot ${slot.key}.`);
        return { status: "published", slot, storyId: story.id, mediaId };
      } catch (error) {
        store.setStatus(story.id, "needs_review");
        store.updateScheduleSlot(slot.key, {
          status: "needs_review",
          storyId: story.id,
          error: error.message,
        }, now().toISOString());
        throw error;
      }
    } catch (error) {
      const slotState = store.getScheduleSlot(slot.key);
      if (slotState?.status === "running") {
        store.updateScheduleSlot(slot.key, {
          status: "failed",
          error: error.message,
        }, now().toISOString());
      }
      throw error;
    }
  };
}
