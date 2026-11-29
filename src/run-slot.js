// One posting run, for GitHub Actions (or any machine without the always-on server).
//
// Default (POST_MODE=interval): post every POST_INTERVAL_MINUTES (15) between POST_START_HOUR (7) and
// POST_END_HOUR (23) UK time, rotating topics, at most DAILY_CAP (90) posts in 24 hours.
// POST_MODE=slots: the six fixed daily slots instead.
//
//   node src/run-slot.js --check      prints "due=true|false" (the workflow skips the heavy steps if false)
//   node src/run-slot.js              restore the database, refresh news, AI summary and photo (Ollama),
//                                     upload the image to the "media" branch, publish, save the database
//   node src/run-slot.js --dry-run    everything except publishing; the database is not saved
//   --track uk_politics               ignore the clock and post that topic (manual test runs)
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { feedsFromEnv } from "./feeds.js";
import { replaceBranchFiles, restoreBranchFile } from "./gitbranch.js";
import { publishPost } from "./instagram.js";
import { createOllamaMatcher } from "./matcher.js";
import { createAutoPublisher, decideIntervalPost, findDueSlot, SLOTS } from "./scheduler.js";
import { createStore } from "./store.js";
import { createOllamaSummarizer } from "./summary.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const env = (name, fallback) => process.env[name] || fallback;
const timeZone = env("SCHEDULE_TIME_ZONE", "Europe/London");
const mode = env("POST_MODE", "interval");
const forcedTrack = option("--track");
const dryRun = flag("--dry-run");
const repository = process.env.GITHUB_REPOSITORY; // owner/name, set by GitHub Actions

const stateDir = path.join(root, "state");
const assetsDirectory = path.join(stateDir, "assets");
const databasePath = path.join(stateDir, "trends.sqlite");
fs.mkdirSync(assetsDirectory, { recursive: true });

// The database (what was seen and posted) comes from the previous run.
const restored = await restoreBranchFile({ cwd: root, branch: "state", path: "trends.sqlite", target: databasePath });
const store = createStore(databasePath);

function decide(now) {
  if (forcedTrack) {
    if (!SLOTS.some((slot) => slot.track === forcedTrack)) throw new Error(`Unknown track: ${forcedTrack}`);
    return { due: true, key: `manual-${now.toISOString()}`, track: forcedTrack, timeZone };
  }
  if (mode === "slots") {
    const slot = findDueSlot(now, timeZone, Number(env("SLOT_GRACE_MINUTES", 90)));
    return slot ? { due: true, ...slot } : { due: false, reason: "no fixed slot due" };
  }
  const stats = store.postingStats(now);
  return decideIntervalPost({
    now,
    timeZone,
    ...stats,
    lastTrack: store.getSetting("lastTrack"),
    intervalMinutes: Number(env("POST_INTERVAL_MINUTES", 15)),
    startHour: Number(env("POST_START_HOUR", 7)),
    endHour: Number(env("POST_END_HOUR", 23)),
    dailyCap: Number(env("DAILY_CAP", 90)),
  });
}

if (flag("--check")) {
  const decision = decide(new Date());
  store.close();
  console.log(decision.due
    ? `due=true (${decision.tracks ? `topics in order: ${decision.tracks.join(", ")}` : decision.track})`
    : `due=false (${decision.reason})`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `due=${decision.due}\n`);
  process.exit(0);
}

console.log(restored ? "Restored the database from the state branch." : "No saved database yet; starting fresh.");

const ollamaUrl = env("OLLAMA_URL", "http://localhost:11434");
const textModel = env("OLLAMA_TEXT_MODEL", "llama3.2:3b");
const config = {
  rssFeeds: feedsFromEnv(process.env.RSS_FEEDS),
  x: { bearerToken: process.env.X_BEARER_TOKEN, woeid: env("X_WOEID", "1"), maxTrends: Number(env("X_MAX_TRENDS", 8)) },
  googleTrends: { region: env("GOOGLE_TRENDS_REGION", "GB") },
  reddit: {},
  scheduleTimeZone: timeZone,
  maxStories: 40,
  igUserId: process.env.IG_USER_ID,
  igAccessToken: process.env.IG_ACCESS_TOKEN,
  metaGraphVersion: env("META_GRAPH_VERSION", "v23.0"),
  pexelsApiKey: process.env.PEXELS_API_KEY,
  pixabayApiKey: process.env.PIXABAY_API_KEY,
  photoMatcher: createOllamaMatcher({ baseUrl: ollamaUrl, textModel, visionModel: process.env.OLLAMA_VISION_MODEL || undefined }),
  summarizer: createOllamaSummarizer({ baseUrl: ollamaUrl, model: textModel }),
  // Images are uploaded to the "media" branch and fetched by Instagram from GitHub's raw file server.
  publicBaseUrl: repository ? `https://raw.githubusercontent.com/${repository}/media/` : process.env.PUBLIC_BASE_URL,
};
const savedRegion = store.getSetting("googleTrendsRegion");
if (savedRegion) config.googleTrends.region = savedRegion;

// Instagram's own counter covers posts made anywhere (including by hand); stay below its 100/day limit.
async function instagramQuotaLeft() {
  if (!config.igUserId || !config.igAccessToken) return null;
  try {
    const url = `https://graph.facebook.com/${config.metaGraphVersion}/${config.igUserId}/content_publishing_limit?` +
      new URLSearchParams({ fields: "quota_usage,config", access_token: config.igAccessToken });
    const body = await (await fetch(url)).json();
    const entry = body.data?.[0];
    return entry ? (entry.config?.quota_total ?? 100) - entry.quota_usage : null;
  } catch {
    return null;
  }
}

const started = Date.now();
const seconds = () => `${((Date.now() - started) / 1000).toFixed(0)}s`;
let result;
let failure = null;
try {
  const quotaLeft = dryRun ? null : await instagramQuotaLeft();
  if (quotaLeft !== null && quotaLeft <= 5) {
    result = { status: "quota", reason: `only ${quotaLeft} Instagram posts left in the 24-hour limit` };
    console.log(`Skipping: ${result.reason}.`);
  } else {
    const runSlot = createAutoPublisher({
      config,
      store,
      assetsDirectory,
      findSlot: (now) => {
        const decision = decide(now);
        if (!decision.due) console.log(`Nothing due: ${decision.reason}.`);
        return decision.due ? decision : null;
      },
      useAgent: true,
      requireLongSummary: true,
      beforePublish: async (post) => {
        const name = path.basename(post.imagePath);
        await replaceBranchFiles({
          cwd: root,
          branch: "media",
          files: [{ path: `assets/${name}`, source: path.join(assetsDirectory, name) }],
          message: `Post image ${name}`,
        });
        console.log(`[${seconds()}] Image uploaded: ${config.publicBaseUrl}assets/${name}`);
        console.log(`----- caption -----\n${post.caption}\n-------------------`);
        if (post.errors.length) console.warn(post.errors.join("\n"));
      },
      publish: dryRun
        ? async () => {
          throw Object.assign(new Error("Dry run: not publishing."), { dryRun: true });
        }
        : publishPost,
    });
    result = await runSlot();
    console.log(`[${seconds()}] Result: ${result.status}${result.slot?.track ? ` (${result.slot.track})` : ""}` +
      `${result.storyId ? `, story ${result.storyId}, media ${result.mediaId}` : ""}`);
  }
} catch (error) {
  if (error.dryRun) {
    console.log(`[${seconds()}] Dry run finished: post built and image uploaded, nothing published.`);
  } else {
    failure = error;
    console.error(`[${seconds()}] Run failed: ${error.message}`);
  }
} finally {
  store.close(); // writes everything into the single database file before it is saved
}

// Save the database for the next run (not for dry runs, so they never mark anything as posted).
if (!dryRun && repository && result?.status !== "no_slot") {
  await replaceBranchFiles({
    cwd: root,
    branch: "state",
    files: [{ path: "trends.sqlite", source: databasePath }],
    message: `State after ${result?.status || "failed"} run`,
  });
  console.log(`[${seconds()}] Database saved to the state branch.`);
}
// Exit explicitly: the feed reader keeps network connections open, which would otherwise keep this
// process (and the GitHub runner) idle for minutes after the work is done.
process.exit(failure ? 1 : 0);
