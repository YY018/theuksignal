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
      const candidates = store.getPostCandidates(slot.track, 3, { region: config.googleTrends?.region });
      const story = candidates.find((candidate) => candidate.prepared_at) ?? candidates[0];
      if (!story) {
        const detail = refreshResult.errors.join("; ") || "No fresh story was available for this source.";
        store.updateScheduleSlot(slot.key, { status: "waiting", error: detail }, now().toISOString());
        console.warn(`No eligible ${slot.track} story for schedule slot ${slot.key}. ${detail}`);
        return { status: "waiting", slot, errors: refreshResult.errors };
      }

      store.setStatus(story.id, "publishing");
      store.updateScheduleSlot(slot.key, { status: "publishing", storyId: story.id }, now().toISOString());
      try {
        const post = await build({ story, config, store, assetsDirectory, useAgent });
        if (beforePublish) await beforePublish(post);
        for (const error of post.errors) console.warn(error);
        const mediaId = await publish({ imagePath: post.imagePath, caption: post.caption, config });
        store.setPublished(story.id, mediaId);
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
