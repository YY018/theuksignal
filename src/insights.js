// Instagram analytics for the dashboard: totals, per-post numbers, best posts, topics and posting times.
// Likes and comments only need the posting token. Reach, views, saves and shares need the
// instagram_manage_insights permission; without it those numbers are reported as unavailable.

const INSIGHT_METRICS = ["reach", "views", "saved", "shares", "total_interactions"];

// Category hashtags the captions carry (see topics.js) -> readable topic names.
const TOPIC_TAGS = {
  politics: "Politics",
  football: "Football",
  sport: "Sport",
  world: "EU, Russia & world",
  scotland: "Scotland",
  ireland: "Ireland",
  culture: "Culture & festivals",
  technology: "Tech",
  science: "Science",
  entertainment: "Entertainment",
  music: "Music",
};

function topicFromCaption(caption = "") {
  const tagLine = caption.split("\n").find((line) => line.trim().startsWith("#news")) || "";
  const tags = tagLine.toLowerCase().match(/#[\p{L}\p{N}]+/gu) || [];
  for (const tag of tags) {
    const topic = TOPIC_TAGS[tag.slice(1)];
    if (topic) return topic;
  }
  return "Other";
}

async function graph(path, params, config, fetchImpl) {
  const url = `https://graph.facebook.com/${config.metaGraphVersion}/${path}?` +
    new URLSearchParams({ ...params, access_token: config.igAccessToken });
  const response = await fetchImpl(url);
  const body = await response.json();
  if (body.error) {
    const error = new Error(body.error.message);
    error.code = body.error.code;
    throw error;
  }
  return body;
}

/** Downloads the account, its posts and (when permitted) each post's insights. */
export async function fetchInsights({ config, fetchImpl = fetch, maxPosts = 200 }) {
  if (!config.igUserId || !config.igAccessToken) throw new Error("Instagram is not configured.");
  const account = await graph(config.igUserId, { fields: "username,followers_count,media_count" }, config, fetchImpl);

  const media = [];
  let page = await graph(`${config.igUserId}/media`, {
    fields: "id,caption,timestamp,permalink,media_type,media_url,thumbnail_url,like_count,comments_count",
    limit: "50",
  }, config, fetchImpl);
  for (;;) {
    media.push(...(page.data || []));
    const next = page.paging?.cursors?.after;
    if (!page.paging?.next || !next || media.length >= maxPosts) break;
    page = await graph(`${config.igUserId}/media`, {
      fields: "id,caption,timestamp,permalink,media_type,media_url,thumbnail_url,like_count,comments_count",
      limit: "50",
      after: next,
    }, config, fetchImpl);
  }

  let insightsAvailable = true;
  let insightsError = "";
  const posts = [];
  for (const item of media.slice(0, maxPosts)) {
    const post = {
      id: item.id,
      permalink: item.permalink,
      timestamp: item.timestamp,
      headline: (item.caption || "").split("\n")[0].trim(),
      topic: topicFromCaption(item.caption),
      image: item.media_type === "VIDEO" ? item.thumbnail_url : item.media_url,
      likes: item.like_count ?? 0,
      comments: item.comments_count ?? 0,
      reach: null,
      views: null,
      saves: null,
      shares: null,
    };
    if (insightsAvailable) {
      try {
        const body = await graph(`${item.id}/insights`, { metric: INSIGHT_METRICS.join(",") }, config, fetchImpl);
        const value = (name) => body.data?.find((entry) => entry.name === name)?.values?.[0]?.value ?? null;
        post.reach = value("reach");
        post.views = value("views");
        post.saves = value("saved");
        post.shares = value("shares");
        post.totalInteractions = value("total_interactions");
      } catch (error) {
        // Permission errors apply to every post, so stop asking; other errors only skip this post.
        if (error.code === 10 || error.code === 200 || /permission/i.test(error.message)) {
          insightsAvailable = false;
          insightsError = error.message;
        }
      }
    }
    post.interactions = post.totalInteractions ??
      post.likes + post.comments + (post.saves ?? 0) + (post.shares ?? 0);
    posts.push(post);
  }
  return { account, posts, insightsAvailable, insightsError, fetchedAt: new Date().toISOString() };
}

function average(values) {
  const list = values.filter((value) => typeof value === "number");
  return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
}

function sum(values) {
  const list = values.filter((value) => typeof value === "number");
  return list.length ? list.reduce((total, value) => total + value, 0) : null;
}

function best(posts, key) {
  const ranked = posts.filter((post) => typeof post[key] === "number").sort((a, b) => b[key] - a[key]);
  return ranked[0] && ranked[0][key] > 0 ? ranked[0] : null;
}

function group(posts, keyOf) {
  const groups = new Map();
  for (const post of posts) {
    const key = keyOf(post);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(post);
  }
  return [...groups.entries()].map(([key, list]) => ({
    key,
    posts: list.length,
    avgLikes: average(list.map((post) => post.likes)),
    avgComments: average(list.map((post) => post.comments)),
    avgInteractions: average(list.map((post) => post.interactions)),
    avgReach: average(list.map((post) => post.reach)),
  }));
}

/** Totals, best posts, and per-topic / per-hour / per-weekday averages (hours in `timeZone`). */
export function summarizeInsights({ account, posts, insightsAvailable, insightsError, fetchedAt }, { timeZone = "Europe/London" } = {}) {
  const hourOf = (post) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(new Date(post.timestamp)));
  const weekdayOf = (post) => new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short" }).format(new Date(post.timestamp));
  return {
    account,
    insightsAvailable,
    insightsError,
    fetchedAt,
    timeZone,
    totals: {
      posts: posts.length,
      followers: account.followers_count ?? null,
      likes: sum(posts.map((post) => post.likes)) ?? 0,
      comments: sum(posts.map((post) => post.comments)) ?? 0,
      interactions: sum(posts.map((post) => post.interactions)) ?? 0,
      reach: insightsAvailable ? sum(posts.map((post) => post.reach)) : null,
      views: insightsAvailable ? sum(posts.map((post) => post.views)) : null,
      saves: insightsAvailable ? sum(posts.map((post) => post.saves)) : null,
      shares: insightsAvailable ? sum(posts.map((post) => post.shares)) : null,
    },
    best: {
      mostLiked: best(posts, "likes"),
      mostCommented: best(posts, "comments"),
      mostViewed: best(posts, "views") ?? best(posts, "reach"),
      mostInteractions: best(posts, "interactions"),
    },
    byTopic: group(posts, (post) => post.topic).sort((a, b) => (b.avgInteractions ?? 0) - (a.avgInteractions ?? 0)),
    byHour: group(posts, hourOf).sort((a, b) => a.key - b.key),
    byWeekday: group(posts, weekdayOf),
    posts: [...posts].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)),
  };
}
