import "dotenv/config";
import express from "express";
import cron from "node-cron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TREND_COUNTRIES } from "./article.js";
import { publishPost } from "./instagram.js";
import { createBackgroundPreparer } from "./autoprepare.js";
import { createClaudeMatcher, createOllamaMatcher } from "./matcher.js";
import { photoProviderConfigured } from "./photos.js";
import { buildPost } from "./post.js";
import { refreshTrends } from "./pipeline.js";
import { startNgrokTunnel } from "./tunnel.js";
import { feedsFromEnv } from "./feeds.js";
import { fetchInsights, summarizeInsights } from "./insights.js";
import { createClaudeSummarizer, createOllamaSummarizer } from "./summary.js";
import { createLinkPagePublisher } from "./linkpage.js";
import { createAutoPublisher, SCHEDULE_CRON, SLOTS } from "./scheduler.js";
import { TOPICS } from "./topics.js";
import { createStore } from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const assetsDirectory = path.resolve(root, process.env.ASSETS_DIRECTORY || "public/assets");
// Photo agent: a local Ollama model if OLLAMA_TEXT_MODEL is set, else Claude if ANTHROPIC_API_KEY is set,
// else none (keyword matching).
function createMatcherFromEnv() {
  if (process.env.OLLAMA_TEXT_MODEL) {
    return createOllamaMatcher({
      baseUrl: process.env.OLLAMA_URL || "http://localhost:11434",
      textModel: process.env.OLLAMA_TEXT_MODEL,
      visionModel: process.env.OLLAMA_VISION_MODEL || undefined,
    });
  }
  if (process.env.ANTHROPIC_API_KEY) return createClaudeMatcher({ apiKey: process.env.ANTHROPIC_API_KEY });
  return null;
}

// Caption summaries: the local Ollama text model if set, else Claude if ANTHROPIC_API_KEY is set, else none.
function createSummarizerFromEnv() {
  if (process.env.OLLAMA_TEXT_MODEL) {
    return createOllamaSummarizer({
      baseUrl: process.env.OLLAMA_URL || "http://localhost:11434",
      model: process.env.OLLAMA_SUMMARY_MODEL || process.env.OLLAMA_TEXT_MODEL,
    });
  }
  if (process.env.ANTHROPIC_API_KEY) return createClaudeSummarizer({ apiKey: process.env.ANTHROPIC_API_KEY });
  return null;
}

const config = {
  rssFeeds: feedsFromEnv(process.env.RSS_FEEDS),
  x: {
    bearerToken: process.env.X_BEARER_TOKEN,
    woeid: process.env.X_WOEID || "1",
    maxTrends: Number(process.env.X_MAX_TRENDS || 8),
  },
  googleTrends: {
    region: process.env.GOOGLE_TRENDS_REGION || "GB",
  },
  scheduleTimeZone: process.env.SCHEDULE_TIME_ZONE || "Europe/London",
  reddit: {
    clientId: process.env.REDDIT_CLIENT_ID,
    clientSecret: process.env.REDDIT_CLIENT_SECRET,
    userAgent: process.env.REDDIT_USER_AGENT || "DailyTrendToInstagram/1.0",
  },
  maxStories: Number(process.env.MAX_STORIES || 40),
  igUserId: process.env.IG_USER_ID,
  igAccessToken: process.env.IG_ACCESS_TOKEN,
  publicBaseUrl: process.env.PUBLIC_BASE_URL,
  metaGraphVersion: process.env.META_GRAPH_VERSION || "v23.0",
  pexelsApiKey: process.env.PEXELS_API_KEY,
  pixabayApiKey: process.env.PIXABAY_API_KEY,
  photoMatcher: createMatcherFromEnv(),
  summarizer: createSummarizerFromEnv(),
  autoPrepareCount: Number(process.env.AUTO_PREPARE_COUNT || 5),
  // "Link in bio" page (GitHub Pages): a local git clone the app updates and pushes after each post.
  linkPageDir: process.env.LINK_PAGE_DIR,
  linkInBio: Boolean(process.env.LINK_PAGE_DIR),
};

const store = createStore(path.resolve(root, process.env.DATABASE_PATH || "data/trends.sqlite"));
// A country chosen in the dashboard overrides GOOGLE_TRENDS_REGION and survives restarts.
const savedRegion = store.getSetting("googleTrendsRegion");
if (savedRegion && TREND_COUNTRIES[savedRegion]) config.googleTrends.region = savedRegion;

// After each refresh, build photo + image + caption for the stories most likely to be posted next.
const preparer = createBackgroundPreparer({
  config, store, assetsDirectory, perTrack: config.autoPrepareCount, log: console,
});

const linkPage = config.linkPageDir
  ? createLinkPagePublisher({
    store,
    repoDir: path.resolve(root, config.linkPageDir),
    assetsDirectory,
    title: process.env.LINK_PAGE_TITLE || "The UK Signal",
    handle: process.env.LINK_PAGE_HANDLE || "",
    timeZone: config.scheduleTimeZone,
  })
  : null;

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use("/assets", express.static(assetsDirectory, { fallthrough: false, maxAge: "1d" }));

function requireToken(req, res, next) {
  const configured = process.env.DASHBOARD_TOKEN;
  if (!configured || configured.length < 24) {
    return res.status(503).json({ error: "Set DASHBOARD_TOKEN to a random secret of at least 24 characters." });
  }
  const supplied = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (supplied !== configured) return res.status(401).json({ error: "Dashboard token required." });
  next();
}

app.get("/", (_req, res) => res.sendFile(path.join(root, "public/index.html")));
// App manifest and icons so Edge/Chrome can install the dashboard as an app.
for (const file of ["manifest.webmanifest", "icon-192.png", "icon-512.png"]) {
  app.get(`/${file}`, (_req, res) => res.sendFile(path.join(root, "public", file)));
}
app.use("/api", requireToken);

app.get("/api/stories", (_req, res) => res.json({ stories: store.list(config.maxStories) }));
app.get("/api/status", (_req, res) => res.json({
  schedule: {
    enabled: true,
    cadence: SCHEDULE_CRON,
    slots: SLOTS.map((slot) => ({ ...slot, label: TOPICS[slot.track].label })),
    timeZone: config.scheduleTimeZone,
    googleTrendsRegion: config.googleTrends.region,
    xTrendsConfigured: Boolean(config.x.bearerToken),
    photosConfigured: photoProviderConfigured(config),
    photoAgent: config.photoMatcher?.name ?? null,
    preparingPosts: preparer.running,
    publicBaseUrl: config.publicBaseUrl || null,
    instagramConfigured: Boolean(
      config.igUserId && config.igAccessToken && config.publicBaseUrl?.startsWith("https://"),
    ),
  },
}));

// Instagram analytics (cached for 10 minutes; ?refresh=1 reloads).
let insightsCache = null;
app.get("/api/insights", async (req, res) => {
  try {
    const fresh = insightsCache && Date.now() - insightsCache.at < 10 * 60_000;
    if (!fresh || req.query.refresh === "1") {
      const raw = await fetchInsights({ config });
      insightsCache = { at: Date.now(), data: summarizeInsights(raw, { timeZone: config.scheduleTimeZone }) };
    }
    res.json(insightsCache.data);
  } catch (error) {
    console.error("Insights failed:", error);
    res.status(502).json({ error: `Could not load Instagram insights: ${error.message}` });
  }
});

app.get("/api/settings", (_req, res) => res.json({
  googleTrendsRegion: config.googleTrends.region,
  countries: TREND_COUNTRIES,
}));

app.put("/api/settings", (req, res) => {
  const region = String(req.body?.googleTrendsRegion || "").toUpperCase();
  if (!TREND_COUNTRIES[region]) return res.status(400).json({ error: "Unsupported Google Trends country." });
  config.googleTrends.region = region;
  store.setSetting("googleTrendsRegion", region);
  res.json({ googleTrendsRegion: region, countries: TREND_COUNTRIES });
});

app.post("/api/refresh", async (_req, res) => {
  try {
    const result = await refreshTrends({ config, store, assetsDirectory });
    if (photoProviderConfigured(config) && config.autoPrepareCount > 0) preparer.start();
    res.json({ ...result, preparingPosts: preparer.running });
  } catch (error) {
    console.error("Trend refresh failed:", error);
    res.status(502).json({ error: error.message });
  }
});

// Builds the post the next schedule slot would publish (image + caption) without publishing it.
app.post("/api/next-post/preview", async (req, res) => {
  try {
    const track = SLOTS.some((slot) => slot.track === req.body?.track) ? req.body.track : "google_trends";
    const [story] = store.getPostCandidates(track, 1, { region: config.googleTrends.region });
    if (!story) return res.status(409).json({ error: `No fresh ${track} story yet. Click Refresh trends first.` });
    const post = await buildPost({ story, config, store, assetsDirectory });
    res.json({ track, ...post, story: store.get(story.id) });
  } catch (error) {
    console.error("Post preview failed:", error);
    res.status(502).json({ error: error.message });
  }
});

// Builds (or rebuilds) one story's post image with a photo and refreshes its caption.
app.post("/api/stories/:id/preview", async (req, res) => {
  const story = store.get(req.params.id);
  if (!story) return res.status(404).json({ error: "Story not found." });
  try {
    // "Find a new photo" asks for a fresh match instead of reusing the cached one.
    const post = await buildPost({ story, config, store, assetsDirectory, rematch: req.body?.rematch === true });
    res.json({ ...post, story: store.get(story.id) });
  } catch (error) {
    console.error(`Preview for story ${story.id} failed:`, error);
    res.status(502).json({ error: error.message });
  }
});

app.post("/api/stories/:id/approve", (req, res) => {
  const story = store.get(req.params.id);
  if (!story) return res.status(404).json({ error: "Story not found." });
  if (story.status === "published") return res.status(409).json({ error: "Story is already published." });
  store.setStatus(story.id, "approved");
  res.json({ story: store.get(story.id) });
});

app.patch("/api/stories/:id/caption", (req, res) => {
  const story = store.get(req.params.id);
  if (!story) return res.status(404).json({ error: "Story not found." });
  if (story.status === "published") return res.status(409).json({ error: "Published captions cannot be edited." });
  if (typeof req.body.caption !== "string" || !req.body.caption.trim() || req.body.caption.length > 2200) {
    return res.status(400).json({ error: "Caption must contain 1–2200 characters." });
  }
  store.setCaption(story.id, req.body.caption.trim());
  res.json({ story: store.get(story.id) });
});

app.post("/api/stories/:id/publish", async (req, res) => {
  const story = store.get(req.params.id);
  if (!story) return res.status(404).json({ error: "Story not found." });
  if (story.status !== "approved") return res.status(409).json({ error: "Approve the story before publishing." });
  store.setStatus(story.id, "publishing");
  try {
    const started = Date.now();
    // Never wait for the AI here: reuse the prepared photo, or match one quickly by keywords.
    const post = await buildPost({ story, config, store, assetsDirectory, useAgent: false });
    const built = Date.now();
    const mediaId = await publishPost({ imagePath: post.imagePath, caption: post.caption, config });
    console.log(`Published story ${story.id}: image ${((built - started) / 1000).toFixed(1)}s, Instagram ${((Date.now() - built) / 1000).toFixed(1)}s.`);
    store.setPublished(story.id, mediaId);
    linkPage?.update();
    res.json({ story: store.get(story.id) });
  } catch (error) {
    store.setStatus(story.id, "approved");
    console.error(`Publishing story ${story.id} failed:`, error);
    res.status(502).json({ error: error.message });
  }
});

const port = Number(process.env.PORT || 3000);
const server = app.listen(port, () => {
  console.log(`Trend review dashboard listening on http://localhost:${port}`);
});

// Instagram downloads post images from PUBLIC_BASE_URL. This second server exposes ONLY /assets, so a
// tunnel to it never exposes the dashboard or API. PUBLIC_BASE_URL=ngrok starts the tunnel automatically.
const assetsPort = Number(process.env.ASSETS_PORT || port + 1);
const assetsApp = express();
assetsApp.disable("x-powered-by");
assetsApp.use("/assets", express.static(assetsDirectory, { fallthrough: false, maxAge: "1d" }));
const assetsServer = assetsApp.listen(assetsPort, () => {
  console.log(`Post images served for Instagram on port ${assetsPort} (images only).`);
});
let tunnel = null;
if (process.env.PUBLIC_BASE_URL === "ngrok") {
  config.publicBaseUrl = undefined;
  // At login the network may not be ready yet, so keep retrying every minute until the tunnel is up.
  const openTunnel = () => startNgrokTunnel(assetsPort)
    .then((started) => {
      tunnel = started;
      config.publicBaseUrl = started.url;
      console.log(`Public image URL (ngrok): ${started.url}`);
    })
    .catch((error) => {
      console.error(`ngrok tunnel not available yet (${error.message}); retrying in 60 seconds.`);
      setTimeout(openTunnel, 60_000);
    });
  openTunnel();
}

const runScheduledPost = createAutoPublisher({ config, store, assetsDirectory });
const schedule = SCHEDULE_CRON;
// AUTO_POST=off: this PC only previews; another runner (GitHub Actions) does the scheduled posting.
if (process.env.AUTO_POST === "off") {
  console.log("Automatic posting is OFF on this PC (AUTO_POST=off); scheduled posts are made elsewhere.");
} else if (cron.validate(schedule)) {
  cron.schedule(schedule, async () => {
    try {
      const result = await runScheduledPost();
      console.log(`Automatic post slot finished with status: ${result.status}.`);
      if (result.status === "published") linkPage?.update();
      if (photoProviderConfigured(config) && config.autoPrepareCount > 0) preparer.start();
    } catch (error) {
      console.error("Automatic Instagram post failed:", error);
    }
  }, { timezone: config.scheduleTimeZone });
  console.log(`Automatic posting schedule: ${SLOTS.map((slot) => `${String(slot.hour).padStart(2, "0")}:00 ${TOPICS[slot.track].label}`).join(", ")} (${config.scheduleTimeZone}).`);
} else {
  console.error(`Invalid automatic publishing schedule: ${schedule}`);
}

function shutdown() {
  tunnel?.stop();
  assetsServer.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
