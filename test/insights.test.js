import test from "node:test";
import assert from "node:assert/strict";
import { fetchInsights, summarizeInsights } from "../src/insights.js";

const config = { igUserId: "123", igAccessToken: "tok", metaGraphVersion: "v23.0" };
const caption = (headline, tag) => `${headline}\n\nSummary.\n\n#news #trending #${tag} #uknews\n\n📰 Credit: BBC News`;

function fakeGraph({ insights = true } = {}) {
  const media = [
    { id: "a", caption: caption("Labour budget row", "politics"), timestamp: "2026-11-29T08:02:00+0000", permalink: "https://ig/a", media_type: "IMAGE", media_url: "https://img/a", like_count: 12, comments_count: 3 },
    { id: "b", caption: caption("Arsenal win derby", "football"), timestamp: "2026-11-29T10:17:00+0000", permalink: "https://ig/b", media_type: "IMAGE", media_url: "https://img/b", like_count: 30, comments_count: 1 },
    { id: "c", caption: caption("Starmer speech", "politics"), timestamp: "2026-11-29T08:47:00+0000", permalink: "https://ig/c", media_type: "IMAGE", media_url: "https://img/c", like_count: 4, comments_count: 9 },
  ];
  const reach = { a: 200, b: 900, c: 150 };
  return async (url) => {
    const { pathname } = new URL(url);
    let body;
    if (pathname.endsWith("/123")) body = { username: "theuksignal", followers_count: 42, media_count: 3 };
    else if (pathname.endsWith("/123/media")) body = { data: media, paging: {} };
    else if (pathname.endsWith("/insights")) {
      const id = pathname.split("/").at(-2);
      body = insights
        ? { data: [{ name: "reach", values: [{ value: reach[id] }] }, { name: "views", values: [{ value: reach[id] * 2 }] }, { name: "saved", values: [{ value: 1 }] }, { name: "shares", values: [{ value: 2 }] }] }
        : { error: { message: "(#10) Application does not have permission for this action", code: 10 } };
    }
    return { json: async () => body };
  };
}

test("insights totals, best posts, topics from hashtags and UK posting hours", async () => {
  const raw = await fetchInsights({ config, fetchImpl: fakeGraph() });
  const summary = summarizeInsights(raw);
  assert.equal(summary.insightsAvailable, true);
  assert.deepEqual(
    { posts: summary.totals.posts, followers: summary.totals.followers, likes: summary.totals.likes, comments: summary.totals.comments, reach: summary.totals.reach },
    { posts: 3, followers: 42, likes: 46, comments: 13, reach: 1250 },
  );
  assert.equal(summary.best.mostLiked.id, "b");
  assert.equal(summary.best.mostCommented.id, "c");
  assert.equal(summary.best.mostViewed.id, "b");
  assert.deepEqual(summary.byTopic.map((row) => [row.key, row.posts]), [["Football", 1], ["Politics", 2]]);
  assert.deepEqual(summary.byHour.map((row) => [row.key, row.posts]), [[8, 2], [10, 1]]);
  // Interactions = likes + comments + saves + shares when total_interactions is not reported.
  assert.equal(summary.posts.find((post) => post.id === "a").interactions, 12 + 3 + 1 + 2);
});

test("without the insights permission, likes and comments still work and reach is unavailable", async () => {
  const summary = summarizeInsights(await fetchInsights({ config, fetchImpl: fakeGraph({ insights: false }) }));
  assert.equal(summary.insightsAvailable, false);
  assert.match(summary.insightsError, /permission/);
  assert.equal(summary.totals.likes, 46);
  assert.equal(summary.totals.reach, null);
  assert.equal(summary.best.mostLiked.id, "b");
  assert.equal(summary.best.mostViewed, null);
});
