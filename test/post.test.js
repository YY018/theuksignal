import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { storyArticle } from "../src/article.js";
import { CARD_HEIGHT, CARD_WIDTH, wrapText } from "../src/cards.js";
import { publishPost } from "../src/instagram.js";
import { findPhoto } from "../src/photos.js";
import { buildPost } from "../src/post.js";
import { createStore } from "../src/store.js";
import { photoQuery } from "../src/topics.js";

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

async function tempStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "post-"));
  const store = createStore(path.join(directory, "t.sqlite"));
  t.after(async () => {
    store.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { store, directory };
}

function saveStory(store, { id, title = `story ${id}`, sources, caption = "generated" }) {
  const now = new Date().toISOString();
  store.saveStory({
    id, title, category: "Technology", score: 1, createdAt: now, updatedAt: now,
    caption, imagePath: `/assets/${id}.jpg`, sources,
  });
  return store.get(id);
}

test("photo queries keep meaningful headline words", () => {
  assert.equal(
    photoQuery("AI labs sitting on 'bombshell' revelations that could cause global chaos"),
    "labs sitting bombshell revelations",
  );
});

test("wrapText truncates long headlines with an ellipsis", () => {
  const lines = wrapText("one two three four five six seven eight nine ten eleven twelve", 10, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith("…"));
});

test("findPhoto skips excluded photos", async () => {
  const fetchImpl = async () => jsonResponse({
    photos: [
      { id: 1, photographer: "A", url: "https://pexels.example/1", src: { large2x: "https://img.example/1.jpg" } },
      { id: 2, photographer: "B", url: "https://pexels.example/2", src: { large2x: "https://img.example/2.jpg" } },
    ],
  });
  const photo = await findPhoto({
    title: "Robot chef", config: { pexelsApiKey: "k" }, excludeIds: new Set(["pexels-1"]), fetchImpl,
  });
  assert.equal(photo.photographer, "B");
});

test("Google Trends stories credit and link the article Google lists for the trend", () => {
  const article = storyArticle({
    title: "tate modern u2",
    sources: [{
      kind: "google_trends",
      region: "GB",
      traffic: "1000+",
      newsItems: [
        { title: "U2 play new songs at the Tate Modern", url: "https://news.example/u2?utm_source=x", source: "The Guardian" },
        { title: "What is on TV", url: "https://news.example/tv", source: "The Telegraph" },
      ],
    }],
  });
  assert.equal(article.headline, "U2 play new songs at the Tate Modern");
  assert.equal(article.sourceName, "The Guardian");
  assert.equal(article.url, "https://news.example/u2");
  assert.match(article.description, /trending on Google in United Kingdom with 1000\+ searches\. Also covered by The Telegraph/);
});

test("buildPost renders a 4:5 photo image and caption, keeping edited captions", async (t) => {
  const { store, directory } = await tempStore(t);
  const photoBytes = await sharp({
    create: { width: 1600, height: 1000, channels: 3, background: "#3366aa" },
  }).jpeg().toBuffer();
  const fetchImpl = async (url) => (String(url).startsWith("https://api.pexels.com")
    ? jsonResponse({ photos: [{ id: 7, photographer: "P7", url: "https://pexels.example", src: { large2x: "https://img.example/x.jpg" } }] })
    : { ok: true, arrayBuffer: async () => photoBytes });
  const sources = [{
    kind: "news", name: "BBC News", url: "https://bbc.example/1", description: "Chips are faster.",
    publishedAt: new Date().toISOString(),
  }];
  const story = saveStory(store, { id: "a", title: "New AI chip doubles battery life", sources });

  const post = await buildPost({ story, config: { pexelsApiKey: "k" }, store, assetsDirectory: directory, fetchImpl });
  const meta = await sharp(path.join(directory, path.basename(post.imagePath))).metadata();
  assert.equal(meta.width, CARD_WIDTH);
  assert.equal(meta.height, CARD_HEIGHT);
  assert.match(post.caption, /🔗 Full article: https:\/\/bbc\.example\/1/);
  assert.match(post.caption, /Photo: P7 via Pexels/);
  assert.equal(store.get("a").image_path, post.imagePath);
  assert.equal(store.get("a").photo.id, "pexels-7");

  store.setCaption("a", "My own caption");
  const again = await buildPost({ story: store.get("a"), config: {}, store, assetsDirectory: directory, fetchImpl });
  assert.equal(again.caption, "My own caption");
});

test("post candidates skip other countries' trends and near-duplicate headlines", async (t) => {
  const { store } = await tempStore(t);
  const now = new Date().toISOString();
  saveStory(store, { id: "uk", sources: [{ kind: "google_trends", region: "GB", publishedAt: now }] });
  saveStory(store, { id: "in", sources: [{ kind: "google_trends", region: "IN", publishedAt: now }] });
  assert.deepEqual(store.getPostCandidates("google_trends", 10, { region: "IN" }).map((s) => s.id), ["in"]);

  saveStory(store, {
    id: "d1", title: "OpenAI counter-sues Apple over alleged theft of trade secrets",
    sources: [{ kind: "news", publishedAt: now }],
  });
  saveStory(store, {
    id: "d2", title: "OpenAI countersues Apple for allegedly stealing trade secrets",
    sources: [{ kind: "news", publishedAt: now }],
  });
  const tech = store.getPostCandidates("x_tech", 10).map((s) => s.id);
  assert.equal(tech.filter((id) => id === "d1" || id === "d2").length, 1);
});

test("publishPost creates an image container, waits for it, then publishes", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const params = options.body ? Object.fromEntries(options.body) : {};
    calls.push({ url: String(url), params });
    if (String(url).includes("fields=status_code")) return jsonResponse({ status_code: "FINISHED" });
    return jsonResponse({ id: params.creation_id ? "media-9" : "container-1" });
  };
  const config = {
    igUserId: "123", igAccessToken: "tok", publicBaseUrl: "https://example.com", metaGraphVersion: "v23.0",
  };
  const mediaId = await publishPost({ imagePath: "/assets/a.jpg", caption: "hi", config, fetchImpl, pollDelayMs: 0 });
  assert.equal(calls[0].params.image_url, "https://example.com/assets/a.jpg");
  assert.equal(calls[0].params.caption, "hi");
  assert.equal(calls.at(-1).params.creation_id, "container-1");
  assert.equal(mediaId, "media-9");
});

test("findPhoto uses Pixabay when only a Pixabay key is set", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return jsonResponse({
      hits: [{ id: 42, user: "pixuser", pageURL: "https://pixabay.example/42", largeImageURL: "https://img.example/42.jpg" }],
    });
  };
  const photo = await findPhoto({ title: "Robot chef opens restaurant", config: { pixabayApiKey: "pk" }, fetchImpl });
  assert.ok(urls[0].startsWith("https://pixabay.com/api/?key=pk&q=robot+chef+opens+restaurant"));
  assert.deepEqual(
    { id: photo.id, provider: photo.provider, photographer: photo.photographer, imageUrl: photo.imageUrl },
    { id: "pixabay-42", provider: "Pixabay", photographer: "pixuser", imageUrl: "https://img.example/42.jpg" },
  );
});
