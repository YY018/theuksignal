import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createLinkPagePublisher, renderLinkPage } from "../src/linkpage.js";
import { createStore } from "../src/store.js";
import { buildPostCaption } from "../src/topics.js";

test("link page lists posts as clickable article links and escapes text", () => {
  const html = renderLinkPage([{
    url: "https://www.bbc.co.uk/news/articles/abc",
    headline: "Labour <unveils> budget",
    sourceName: "BBC News",
    category: "Politics",
    publishedAt: "2026-11-29T08:00:00Z",
    thumbnail: "img/a.jpg",
  }], { title: "The UK Signal", handle: "@theuksignal" });
  assert.match(html, /<a class="card" href="https:\/\/www\.bbc\.co\.uk\/news\/articles\/abc"/);
  assert.match(html, /Labour &lt;unveils&gt; budget/);
  assert.match(html, /Read the full article on BBC News/);
  assert.match(html, /@theuksignal/);
});

test("with a link-in-bio page, captions point to the bio and keep a copyable URL", () => {
  const story = {
    title: "Chip shortage eases", category: "Technology",
    sources: [{ kind: "news", name: "BBC News", url: "https://bbc.example/1" }],
  };
  assert.match(buildPostCaption(story, { linkInBio: true }), /🔗 Full article: tap the link in our bio\nhttps:\/\/bbc\.example\/1/);
  assert.match(buildPostCaption(story), /🔗 Full article: https:\/\/bbc\.example\/1/);
});

test("publisher writes the page with thumbnails, commits and pushes; no push when nothing changed", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "linkpage-"));
  let store;
  t.after(async () => {
    store?.close(); // close the database before deleting its folder (Windows locks open files)
    await fs.rm(directory, { recursive: true, force: true });
  });
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const remote = path.join(directory, "remote.git");
  const repo = path.join(directory, "site");
  const assets = path.join(directory, "assets");
  await fs.mkdir(assets);
  git(directory, "init", "--bare", "-b", "main", remote);
  git(directory, "clone", remote, repo);
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");

  await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335" } }).jpeg().toFile(path.join(assets, "a-1.jpg"));
  store = createStore(path.join(directory, "t.sqlite"));
  const now = new Date().toISOString();
  store.saveStory({
    id: "a", title: "Starmer sets out plan", category: "Politics", score: 1, createdAt: now, updatedAt: now,
    caption: "c", imagePath: "/assets/a-1.jpg",
    sources: [{ kind: "news", name: "BBC News", url: "https://bbc.example/a", topic: "uk_politics", publishedAt: now }],
  });
  store.setImagePath("a", "/assets/a-1.jpg");
  store.setPublished("a", "media-1");

  const log = { log() {}, error(message) { throw new Error(message); } };
  const publisher = createLinkPagePublisher({ store, repoDir: repo, assetsDirectory: assets, log });
  const first = await publisher.update();
  assert.deepEqual(first, { count: 1, pushed: true });
  const html = git(remote, "show", "main:index.html");
  assert.match(html, /href="https:\/\/bbc\.example\/a"/);
  assert.match(html, /img\/a\.jpg/);
  const thumb = await sharp(path.join(repo, "img", "a.jpg")).metadata();
  assert.deepEqual([thumb.width, thumb.height], [192, 240]);

  const second = await publisher.update();
  assert.deepEqual(second, { count: 1, pushed: false });
});
