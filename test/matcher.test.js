import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { prepareTopStories } from "../src/autoprepare.js";
import { createClaudeMatcher, createOllamaMatcher } from "../src/matcher.js";
import { buildPost } from "../src/post.js";
import { createStore } from "../src/store.js";

const imageBytes = await sharp({
  create: { width: 800, height: 600, channels: 3, background: "#2a6f3a" },
}).jpeg().toBuffer();

function jsonResponse(body) {
  return { ok: true, status: 200, json: async () => body };
}

// Fake Pixabay: every search returns two photos whose ids include the query.
function pixabayFetch(searches = []) {
  return async (url) => {
    const text = String(url);
    if (text.startsWith("https://pixabay.com/api/")) {
      const query = new URL(text).searchParams.get("q");
      searches.push(query);
      const slug = query.replace(/\s+/g, "-");
      return jsonResponse({
        hits: [1, 2].map((n) => ({
          id: `${slug}-${n}`,
          user: `user-${slug}-${n}`,
          pageURL: `https://pixabay.example/${slug}-${n}`,
          largeImageURL: `https://img.example/${slug}-${n}-large.jpg`,
          webformatURL: `https://img.example/${slug}-${n}-preview.jpg`,
        })),
      });
    }
    return { ok: true, status: 200, arrayBuffer: async () => imageBytes };
  };
}

// Fake Anthropic client: first call returns queries, second returns a choice.
function fakeClient({ queries = ["cricket stumps", "cricket stadium"], choice = 3, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        async create(params) {
          calls.push(params);
          if (fail) throw new Error("API down");
          const schema = params.output_config.format.schema;
          const answer = schema.properties.queries ? { queries } : { choice, reason: "Shows cricket stumps." };
          return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }] };
        },
      },
    },
  };
}

async function tempStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "matcher-"));
  const store = createStore(path.join(directory, "t.sqlite"));
  t.after(async () => {
    store.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { store, directory };
}

function cricketStory(store, id = "cricket") {
  const now = new Date().toISOString();
  store.saveStory({
    id, title: "dhruv jurel", category: "Sport", score: 5, createdAt: now, updatedAt: now,
    caption: "c", imagePath: `/assets/${id}.jpg`,
    sources: [{
      kind: "google_trends", region: "GB", publishedAt: now, traffic: "5000+",
      newsItems: [{ title: "Ball by Ball Commentary - NZ vs IND, 2nd Test", source: "Cricinfo", url: "https://www.cricinfo.com/x" }],
    }],
  });
  return store.get(id);
}

test("Claude writes searches, sees the candidates, and its pick becomes the post photo", async (t) => {
  const { store, directory } = await tempStore(t);
  const client = fakeClient();
  const searches = [];
  const config = { pixabayApiKey: "pk", photoMatcher: createClaudeMatcher({ client }) };

  const post = await buildPost({
    story: cricketStory(store), config, store, assetsDirectory: directory, fetchImpl: pixabayFetch(searches),
  });

  // Claude's two searches, then the detected sport to fill the candidate list.
  assert.deepEqual(searches, ["cricket stumps", "cricket stadium", "cricket match"]);
  assert.equal(client.calls.length, 2);
  const [queryCall, choiceCall] = client.calls;
  assert.equal(queryCall.model, "claude-opus-5-5");
  assert.equal(queryCall.fallbacks, "default");
  assert.match(queryCall.messages[0].content[0].text, /Detected sport: cricket match/);
  assert.equal(choiceCall.messages[0].content.filter((block) => block.type === "image").length, 6);
  // Choice 3 = first photo of the second query.
  assert.equal(post.photo.id, "pixabay-cricket-stadium-1");
  assert.equal(post.photo.reason, "Shows cricket stumps.");
  assert.match(post.caption, /Photo: user-cricket-stadium-1 via Pixabay/);
  assert.ok(store.get("cricket").prepared_at);
});

test("when Claude rejects every candidate, the post uses no photo and remembers that", async (t) => {
  const { store, directory } = await tempStore(t);
  const client = fakeClient({ choice: 0 });
  const config = { pixabayApiKey: "pk", photoMatcher: createClaudeMatcher({ client }) };
  const post = await buildPost({ story: cricketStory(store), config, store, assetsDirectory: directory, fetchImpl: pixabayFetch() });
  assert.equal(post.photo, null);
  assert.equal(store.get("cricket").photo.none, true);
  assert.doesNotMatch(post.caption, /📷/);

  // A rebuild reuses the decision instead of asking Claude again.
  await buildPost({ story: store.get("cricket"), config, store, assetsDirectory: directory, fetchImpl: pixabayFetch() });
  assert.equal(client.calls.length, 2);
});

test("if Claude fails, keyword matching still finds a photo", async (t) => {
  const { store, directory } = await tempStore(t);
  const searches = [];
  const config = { pixabayApiKey: "pk", photoMatcher: createClaudeMatcher({ client: fakeClient({ fail: true }) }) };
  const post = await buildPost({
    story: cricketStory(store), config, store, assetsDirectory: directory, fetchImpl: pixabayFetch(searches),
  });
  assert.equal(searches[0], "cricket match");
  assert.ok(post.photo);
  assert.match(post.errors[0], /Photo agent .* failed, using keyword match: API down/);
});

test("prepareTopStories builds posts for top candidates once", async (t) => {
  const { store, directory } = await tempStore(t);
  cricketStory(store, "one");
  const config = { pixabayApiKey: "pk", googleTrends: { region: "GB" } };
  const log = { warn() {}, log() {} };
  const first = await prepareTopStories({ config, store, assetsDirectory: directory, log });
  const second = await prepareTopStories({ config, store, assetsDirectory: directory, log });
  assert.equal(first.prepared, 1);
  assert.equal(second.prepared, 0);
});

// Fake Ollama server on top of the fake Pixabay fetch.
function ollamaFetch({ choice = 2, calls = [] } = {}) {
  const pixabay = pixabayFetch();
  return async (url, options) => {
    if (!String(url).endsWith("/api/chat")) return pixabay(url, options);
    const body = JSON.parse(options.body);
    calls.push(body);
    const answer = body.format.properties.queries ? { queries: ["Cricket Stumps", "cricket stumps", "pitch"] } : { choice, reason: "Stumps on a pitch." };
    return { ok: true, status: 200, json: async () => ({ message: { content: JSON.stringify(answer) } }) };
  };
}

test("local Ollama matcher: text model writes searches, vision model picks from one contact sheet", async (t) => {
  const { store, directory } = await tempStore(t);
  const calls = [];
  const fetchImpl = ollamaFetch({ calls });
  const matcher = createOllamaMatcher({ textModel: "llama3.2:3b", visionModel: "gemma3:4b", fetchImpl });
  const config = { pixabayApiKey: "pk", photoMatcher: matcher };
  const post = await buildPost({ story: cricketStory(store), config, store, assetsDirectory: directory, fetchImpl });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, "llama3.2:3b");
  assert.equal(calls[1].model, "gemma3:4b");
  assert.equal(calls[1].messages[0].images.length, 1); // all candidates in one grid image
  const sheet = await sharp(Buffer.from(calls[1].messages[0].images[0], "base64")).metadata();
  assert.deepEqual([sheet.width, sheet.height], [960, 480]); // 3x2 grid of 6 candidates
  assert.equal(post.photo.id, "pixabay-cricket-stumps-2");
  assert.equal(post.photo.matchedBy, "Ollama (llama3.2:3b + gemma3:4b)");
});

test("local matcher without a vision model uses the first result of its best search", async (t) => {
  const { store, directory } = await tempStore(t);
  const fetchImpl = ollamaFetch();
  const config = { pixabayApiKey: "pk", photoMatcher: createOllamaMatcher({ textModel: "llama3.2:3b", fetchImpl }) };
  const post = await buildPost({ story: cricketStory(store), config, store, assetsDirectory: directory, fetchImpl });
  assert.equal(post.photo.id, "pixabay-cricket-stumps-1");
  assert.match(post.photo.reason, /no local vision model/);
});

test("publishing with useAgent: false never calls the AI and still gets a photo quickly", async (t) => {
  const { store, directory } = await tempStore(t);
  const client = fakeClient();
  const config = { pixabayApiKey: "pk", photoMatcher: createClaudeMatcher({ client }) };
  const post = await buildPost({
    story: cricketStory(store), config, store, assetsDirectory: directory, fetchImpl: pixabayFetch(), useAgent: false,
  });
  assert.equal(client.calls.length, 0);
  assert.ok(post.photo);
});
