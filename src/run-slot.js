// One scheduled posting run, for GitHub Actions (or any machine without the always-on server).
//
//   node src/run-slot.js --check      prints "due=true|false" and the slot (for the workflow to skip early)
//   node src/run-slot.js              posts the due slot: restore database, refresh news, AI summary and
//                                     photo (Ollama), upload the image to the "media" branch, publish,
//                                     then save the database to the "state" branch
//   node src/run-slot.js --dry-run    everything except publishing (and the slot is not marked as done)
//   --track uk_politics               ignore the clock and post that topic (manual test runs)
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { feedsFromEnv } from "./feeds.js";
import { replaceBranchFiles, restoreBranchFile } from "./gitbranch.js";
import { publishPost } from "./instagram.js";
import { createOllamaMatcher } from "./matcher.js";
import { createAutoPublisher, findDueSlot, SLOTS } from "./scheduler.js";
import { createStore } from "./store.js";
import { createOllamaSummarizer } from "./summary.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const timeZone = process.env.SCHEDULE_TIME_ZONE || "Europe/London";
const graceMinutes = Number(process.env.SLOT_GRACE_MINUTES || 90);
const forcedTrack = option("--track");

function dueSlot(now) {
  if (forcedTrack) {
    if (!SLOTS.some((slot) => slot.track === forcedTrack)) throw new Error(`Unknown track: ${forcedTrack}`);
    return { key: `manual-${now.toISOString()}`, hour: null, track: forcedTrack, timeZone };
  }
  return findDueSlot(now, timeZone, graceMinutes);
}

if (flag("--check")) {
  const slot = dueSlot(new Date());
  console.log(slot ? `due=true\ntrack=${slot.track}\nkey=${slot.key}` : "due=false");
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, slot ? `due=true\ntrack=${slot.track}\n` : "due=false\n");
  }
  process.exit(0);
}

const dryRun = flag("--dry-run");
const repository = process.env.GITHUB_REPOSITORY; // owner/name, set by GitHub Actions
const stateDir = path.join(root, "state");
const assetsDirectory = path.join(root, "state", "assets");
const databasePath = path.join(stateDir, "trends.sqlite");
fs.mkdirSync(assetsDirectory, { recursive: true });

// 1. Restore the database (what was seen and posted) from the previous run.
const restored = await restoreBranchFile({ cwd: root, branch: "state", path: "trends.sqlite", target: databasePath });
console.log(restored ? "Restored the database from the state branch." : "No saved database yet; starting fresh.");

const ollamaUrl = process.env.OLLAMA_URL || "http://localhost:11434";
const textModel = process.env.OLLAMA_TEXT_MODEL || "llama3.2:3b";
const config = {
  rssFeeds: feedsFromEnv(process.env.RSS_FEEDS),
  x: { bearerToken: process.env.X_BEARER_TOKEN, woeid: process.env.X_WOEID || "1", maxTrends: Number(process.env.X_MAX_TRENDS || 8) },
  googleTrends: { region: process.env.GOOGLE_TRENDS_REGION || "GB" },
  reddit: {},
  scheduleTimeZone: timeZone,
  maxStories: 40,
  igUserId: process.env.IG_USER_ID,
  igAccessToken: process.env.IG_ACCESS_TOKEN,
  metaGraphVersion: process.env.META_GRAPH_VERSION || "v23.0",
  pexelsApiKey: process.env.PEXELS_API_KEY,
  pixabayApiKey: process.env.PIXABAY_API_KEY,
  photoMatcher: createOllamaMatcher({ baseUrl: ollamaUrl, textModel, visionModel: process.env.OLLAMA_VISION_MODEL || undefined }),
  summarizer: createOllamaSummarizer({ baseUrl: ollamaUrl, model: textModel }),
  // Images are uploaded to the "media" branch and fetched by Instagram from GitHub's raw file server.
  publicBaseUrl: repository ? `https://raw.githubusercontent.com/${repository}/media/` : process.env.PUBLIC_BASE_URL,
};

const store = createStore(databasePath);
const savedRegion = store.getSetting("googleTrendsRegion");
if (savedRegion) config.googleTrends.region = savedRegion;

const started = Date.now();
const seconds = () => `${((Date.now() - started) / 1000).toFixed(0)}s`;
let result;
let failure = null;
try {
  const runSlot = createAutoPublisher({
    config,
    store,
    assetsDirectory,
    findSlot: (now) => dueSlot(now),
    useAgent: true,
    beforePublish: async (post) => {
      const file = path.join(assetsDirectory, path.basename(post.imagePath));
      await replaceBranchFiles({
        cwd: root,
        branch: "media",
        files: [{ path: `assets/${path.basename(post.imagePath)}`, source: file }],
        message: `Post image ${path.basename(post.imagePath)}`,
      });
      console.log(`[${seconds()}] Image uploaded: ${config.publicBaseUrl}assets/${path.basename(post.imagePath)}`);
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
  console.log(`[${seconds()}] Slot result: ${result.status}${result.storyId ? ` (story ${result.storyId}, media ${result.mediaId})` : ""}`);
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

// 2. Save the database for the next run (skipped for dry runs so the slot can be tried again for real).
if (!dryRun && repository) {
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
