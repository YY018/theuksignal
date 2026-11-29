import Parser from "rss-parser";
import { articleTopic } from "./feeds.js";
import { isTechnologyTrend } from "./topics.js";

const rssParser = new Parser({ timeout: 12_000 });
const trendsParser = new Parser({
  timeout: 12_000,
  customFields: {
    item: [["ht:approx_traffic", "approxTraffic"], ["ht:news_item", "newsItems", { keepArray: true }]],
  },
});

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function cleanText(value = "") {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
}

function parseDate(value) {
  const date = new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function isHttpUrl(value) {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

// Video/audio programme pages (e.g. BBC iPlayer episodes) are not articles worth summarising.
function isMediaPage(url) {
  return /\/(iplayer|sounds|programmes|av|videos?|podcasts?|live)\//i.test(new URL(url).pathname);
}

// `feeds` entries are { url, topic } (or bare URL strings); each item remembers its feed's topic.
async function collectRss(feeds) {
  const list = feeds.map((feed) => (typeof feed === "string" ? { url: feed, topic: null } : feed));
  const results = await Promise.allSettled(
    list.map(async (source) => {
      const feedUrl = source.url;
      const feed = await rssParser.parseURL(feedUrl);
      return (feed.items || []).slice(0, 25).map((item) => ({
        title: cleanText(item.title),
        description: cleanText(item.contentSnippet || item.summary || item.content),
        url: item.link,
        name: source.name || feed.title || new URL(feedUrl).hostname,
        kind: "news",
        topic: articleTopic(source, item.link, (item.categories || []).map((c) => (typeof c === "string" ? c : c?._ || ""))),
        engagement: 0,
        publishedAt: parseDate(item.isoDate || item.pubDate),
      })).filter((item) => item.title && isHttpUrl(item.url) && !isMediaPage(item.url));
    }),
  );
  return {
    items: results.flatMap((result) => result.status === "fulfilled" ? result.value : []),
    errors: results.flatMap((result, index) =>
      result.status === "rejected" ? [`RSS ${list[index].url}: ${result.reason.message}`] : [],
    ),
  };
}

async function collectX({ bearerToken, woeid, maxTrends }) {
  if (!bearerToken) return { items: [], errors: [] };
  const headers = { Authorization: `Bearer ${bearerToken}` };
  const response = await fetch(`https://api.x.com/2/trends/by/woeid/${encodeURIComponent(woeid)}`, { headers });
  if (!response.ok) throw new Error(`X trends API returned HTTP ${response.status}`);
  const trendsBody = await response.json();
  const trends = (trendsBody.data || [])
    .filter((trend) => isTechnologyTrend(trend.trend_name))
    .slice(0, maxTrends);
  const items = [];
  const errors = [];

  for (const trend of trends) {
    const query = `${trend.trend_name} lang:en -is:retweet`;
    const params = new URLSearchParams({
      query,
      max_results: "50",
      "tweet.fields": "created_at,public_metrics,author_id",
      "user.fields": "name,username,verified,public_metrics",
      expansions: "author_id",
    });
    const searchResponse = await fetch(`https://api.x.com/2/tweets/search/recent?${params}`, { headers });
    if (!searchResponse.ok) {
      errors.push(`X search "${trend.trend_name}": HTTP ${searchResponse.status}`);
      continue;
    }
    const body = await searchResponse.json();
    const authors = new Map((body.includes?.users || []).map((user) => [user.id, user]));
    const ranked = (body.data || []).sort((a, b) => tweetEngagement(b) - tweetEngagement(a)).slice(0, 3);
    for (const tweet of ranked) {
      const author = authors.get(tweet.author_id);
      const name = author ? `@${author.username}` : "X user";
      items.push({
        title: trend.trend_name,
        description: cleanText(tweet.text),
        url: `https://x.com/i/web/status/${tweet.id}`,
        name,
        kind: "x",
        engagement: tweetEngagement(tweet),
        publishedAt: parseDate(tweet.created_at),
        authorVerified: Boolean(author?.verified),
        authorFollowers: author?.public_metrics?.followers_count || 0,
      });
    }
  }
  return { items, errors };
}

async function collectGoogleTrends({ enabled = true, region = "GB" } = {}) {
  if (!enabled) return { items: [], errors: [] };
  const url = `https://trends.google.com/trending/rss?geo=${encodeURIComponent(region)}`;
  const feed = await trendsParser.parseURL(url);
  const items = (feed.items || []).slice(0, 50).map((item) => {
    const title = cleanText(item.title);
    // The original articles Google links to for this trend (publisher, headline, URL).
    const newsItems = (item.newsItems || []).map((news) => ({
      title: cleanText(firstValue(news["ht:news_item_title"]) || ""),
      url: firstValue(news["ht:news_item_url"]),
      source: cleanText(firstValue(news["ht:news_item_source"]) || ""),
    })).filter((news) => news.title && isHttpUrl(news.url)).slice(0, 3);
    return {
      title,
      description: newsItems[0]?.title || cleanText(item.contentSnippet || item.summary || item.content),
      // Every feed item shares the feed's own link, so build a unique URL per trend for de-duplication.
      url: `https://trends.google.com/trends/explore?geo=${encodeURIComponent(region)}&q=${encodeURIComponent(title)}`,
      name: "Google Trends",
      kind: "google_trends",
      region,
      traffic: firstValue(item.approxTraffic) || "",
      newsItems,
      engagement: parseTraffic(item),
      publishedAt: parseDate(item.isoDate || item.pubDate),
    };
  }).filter((item) => item.title);
  return { items, errors: [] };
}

function parseTraffic(item) {
  const raw = firstValue(item.approxTraffic) || item["ht:approx_traffic"] || item.approx_traffic || "0";
  const match = String(raw).match(/([\d,.]+)\s*([KMB])?/i);
  if (!match) return 0;
  const magnitude = { K: 1_000, M: 1_000_000, B: 1_000_000_000 }[match[2]?.toUpperCase()] || 1;
  const number = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(number) ? number * magnitude : 0;
}

function tweetEngagement(tweet) {
  const metrics = tweet.public_metrics || {};
  return (metrics.like_count || 0) + (metrics.retweet_count || 0) * 2 +
    (metrics.reply_count || 0) + (metrics.quote_count || 0) * 2;
}

async function collectReddit({ clientId, clientSecret, userAgent }) {
  if (!clientId || !clientSecret) return { items: [], errors: [] };
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const tokenResponse = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": userAgent,
    },
    body: "grant_type=client_credentials",
  });
  if (!tokenResponse.ok) throw new Error(`Reddit OAuth returned HTTP ${tokenResponse.status}`);
  const token = (await tokenResponse.json()).access_token;
  const response = await fetch("https://oauth.reddit.com/r/all/hot?limit=100&raw_json=1", {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": userAgent },
  });
  if (!response.ok) throw new Error(`Reddit API returned HTTP ${response.status}`);
  const body = await response.json();
  const items = (body.data?.children || []).map(({ data }) => ({
    title: cleanText(data.title),
    description: cleanText(data.selftext),
    url: `https://www.reddit.com${data.permalink}`,
    name: `r/${data.subreddit}`,
    kind: "reddit",
    engagement: (data.score || 0) + (data.num_comments || 0) * 2,
    publishedAt: parseDate(data.created_utc * 1000),
  }));
  return { items, errors: [] };
}

export async function collectAll(config) {
  const tasks = [
    collectRss(config.rssFeeds),
    collectX(config.x),
    collectGoogleTrends(config.googleTrends),
    collectReddit(config.reddit),
  ];
  const results = await Promise.allSettled(tasks);
  const errors = [];
  const items = [];
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") {
      items.push(...result.value.items);
      errors.push(...result.value.errors);
    } else {
      errors.push(`${["RSS", "X", "Google Trends", "Reddit"][index]}: ${result.reason.message}`);
    }
  }
  return { items, errors };
}
