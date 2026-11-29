import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { refreshTrends } from "../src/pipeline.js";
import { createStore } from "../src/store.js";

test("groups a similar headline on a later refresh instead of creating a repeat", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "daily-signal-"));
  let feedNumber = 0;
  const feedServer = http.createServer((_request, response) => {
    feedNumber += 1;
    const title = feedNumber === 1
      ? "AI startup launches a faster chip"
      : "Startup launches faster AI chip";
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(`<?xml version="1.0"?><rss version="2.0"><channel>
      <title>Test feed</title><item><title>${title}</title>
      <link>https://news.example/story-${feedNumber}</link>
      <pubDate>${new Date().toUTCString()}</pubDate></item>
    </channel></rss>`);
  });
  await new Promise((resolve) => feedServer.listen(0, "127.0.0.1", resolve));
  const address = feedServer.address();
  const store = createStore(path.join(directory, "trends.sqlite"));
  t.after(async () => {
    store.close();
    await new Promise((resolve) => feedServer.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });

  const config = {
    rssFeeds: [`http://127.0.0.1:${address.port}/feed.xml`],
    x: {},
    googleTrends: { enabled: false },
    reddit: {},
    maxStories: 40,
  };
  const first = await refreshTrends({ config, store, assetsDirectory: path.join(directory, "assets") });
  const second = await refreshTrends({ config, store, assetsDirectory: path.join(directory, "assets") });
  const stories = store.list();

  assert.equal(first.newItems, 1);
  assert.equal(second.newItems, 1);
  assert.equal(stories.length, 1);
  assert.equal(stories[0].sources.length, 2);
});
