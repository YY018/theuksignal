import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { storyArticle } from "./article.js";

const run = promisify(execFile);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function formatDate(iso, timeZone) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(date);
}

/** The public "link in bio" page: latest posts with clickable links to the original articles. */
export function renderLinkPage(posts, { title = "The UK Signal", handle = "", timeZone = "Europe/London" } = {}) {
  const items = posts.map((post) => `
      <li>
        <a class="card" href="${escapeHtml(post.url)}" rel="noopener">
          ${post.thumbnail ? `<img src="${escapeHtml(post.thumbnail)}" alt="" loading="lazy" width="96" height="120">` : ""}
          <span class="text">
            <span class="meta">${escapeHtml(post.category)} · ${escapeHtml(formatDate(post.publishedAt, timeZone))}</span>
            <span class="headline">${escapeHtml(post.headline)}</span>
            <span class="source">Read the full article on ${escapeHtml(post.sourceName)} →</span>
          </span>
        </a>
      </li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} — latest stories</title>
  <meta name="description" content="Links to the original articles behind ${escapeHtml(title)}'s latest Instagram posts.">
  <style>
    :root { --bg: #f6f5fb; --card: #ffffff; --text: #16182a; --muted: #5d6178; --accent: #6544d1; --border: #e3e1ee; }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #10131d; --card: #1a1f2e; --text: #edf0f7; --muted: #a3a9be; --accent: #b6a7ff; --border: #2e3549; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
    main { max-width: 640px; margin: 0 auto; padding: 24px 16px 48px; }
    header { text-align: center; margin-bottom: 20px; }
    h1 { font-size: 1.5rem; margin: 0 0 4px; }
    header p { margin: 0; color: var(--muted); font-size: .95rem; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
    .card { display: flex; gap: 12px; padding: 10px; background: var(--card); border: 1px solid var(--border); border-radius: 14px; color: inherit; text-decoration: none; }
    .card:hover, .card:focus-visible { border-color: var(--accent); }
    img { flex: 0 0 96px; width: 96px; height: 120px; object-fit: cover; border-radius: 10px; background: var(--border); }
    .text { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
    .meta { color: var(--muted); font-size: .8rem; }
    .headline { font-weight: 650; overflow-wrap: anywhere; }
    .source { color: var(--accent); font-size: .9rem; margin-top: auto; }
    footer { margin-top: 28px; text-align: center; color: var(--muted); font-size: .8rem; }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${escapeHtml(title)}</h1>
      <p>${handle ? `${escapeHtml(handle)} · ` : ""}Tap a story to read the original article.</p>
    </header>
    <ul>${items || "<li>No stories yet.</li>"}
    </ul>
    <footer>Headlines link to the original publishers. Photos on our posts are illustrative stock images.</footer>
  </main>
</body>
</html>
`;
}

/**
 * Keeps a GitHub Pages "link in bio" site up to date. `repoDir` is a local git clone whose `main`
 * branch GitHub Pages serves. After each post, `update()` rewrites index.html with the latest published
 * posts (with small thumbnails) and pushes it. Updates run one at a time; failures are logged, never thrown.
 */
export function createLinkPagePublisher({ store, repoDir, assetsDirectory, limit = 30, title, handle, timeZone, log = console }) {
  let queue = Promise.resolve();

  async function git(...args) {
    return run("git", args, { cwd: repoDir, timeout: 120_000, windowsHide: true });
  }

  async function writeSite() {
    const posts = [];
    await fs.mkdir(path.join(repoDir, "img"), { recursive: true });
    for (const story of store.listPublished(limit)) {
      const article = storyArticle(story);
      let thumbnail = "";
      const imageFile = story.image_path ? path.join(assetsDirectory, path.basename(story.image_path)) : "";
      if (imageFile) {
        const name = `img/${story.id}.jpg`;
        const target = path.join(repoDir, name);
        try {
          await fs.access(target);
          thumbnail = name;
        } catch {
          try {
            await sharp(imageFile).resize(192, 240, { fit: "cover" }).jpeg({ quality: 72 }).toFile(target);
            thumbnail = name;
          } catch {
            thumbnail = "";
          }
        }
      }
      posts.push({
        url: article.url,
        headline: article.headline,
        sourceName: article.sourceName,
        category: story.category,
        publishedAt: story.published_at || story.updated_at,
        thumbnail,
      });
    }
    await fs.writeFile(path.join(repoDir, "index.html"), renderLinkPage(posts, { title, handle, timeZone }));
    await fs.writeFile(path.join(repoDir, ".nojekyll"), "");
    return posts.length;
  }

  async function updateNow() {
    const count = await writeSite();
    await git("add", "-A");
    const { stdout } = await git("status", "--porcelain");
    if (!stdout.trim()) return { count, pushed: false };
    await git("commit", "-m", `Update latest stories (${count})`);
    await git("push", "origin", "HEAD:main");
    return { count, pushed: true };
  }

  return {
    update() {
      queue = queue.then(updateNow).then(
        (result) => {
          if (result.pushed) log.log(`Link-in-bio page updated with ${result.count} stories.`);
          return result;
        },
        (error) => {
          log.error(`Link-in-bio page update failed: ${error.message}`);
          return { error: error.message };
        },
      );
      return queue;
    },
  };
}
