// News feeds read on every refresh, each tagged with the posting topic it mainly feeds.
// Extra feeds can be added in .env as RSS_FEEDS=topic|url,topic|url (a bare url has no topic).
export const DEFAULT_FEEDS = [
  { topic: "uk_politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml" },
  { topic: "uk_politics", url: "https://www.theguardian.com/politics/rss" },
  { topic: "football", url: "https://feeds.bbci.co.uk/sport/football/rss.xml" },
  { topic: "football", url: "https://www.theguardian.com/football/rss" },
  { topic: "europe", url: "https://feeds.bbci.co.uk/news/world/europe/rss.xml" },
  { topic: "europe", url: "https://www.theguardian.com/world/eu/rss" },
  { topic: "europe", url: "https://www.theguardian.com/world/russia/rss" },
  { topic: "celtic", url: "https://feeds.bbci.co.uk/news/scotland/rss.xml" },
  { topic: "celtic", url: "https://feeds.bbci.co.uk/news/northern_ireland/rss.xml" },
  { topic: "celtic", url: "https://www.theguardian.com/uk/scotland/rss" },
  {
    topic: "celtic",
    name: "RTÉ News",
    url: "https://www.rte.ie/feeds/rss/?index=/news/",
    // RTÉ's general feed mixes Irish and world news; the item's RSS category or link section decides.
    routes: [
      [/category:europe\b|rte\.ie\/news\/europe\//i, "europe"],
      [/category:soccer\b|rte\.ie\/sport\/soccer\//i, "football"],
      [/category:(world|business|sport|us|middle east|africa|asia)\b|rte\.ie\/(news\/(world|us|middle-east|africa|asia|business)|sport)\//i, null],
    ],
  },
  { topic: "celtic", name: "RTÉ", url: "https://www.rte.ie/feeds/rss/?index=/entertainment/" },
  { topic: "celtic", name: "The Irish Times", url: "https://www.irishtimes.com/arc/outboundfeeds/feed-irish-news/?outputType=xml" },
  { topic: "culture", url: "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml" },
  { topic: "culture", url: "https://www.theguardian.com/uk/culture/rss" },
  { topic: "tech", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
  { topic: "tech", url: "https://www.theguardian.com/technology/rss" },
];

/**
 * The topic for one article: the first route of its feed matching the article link or its RSS
 * categories (tested as "category:<name>"), else the feed's topic.
 */
export function articleTopic(feed, url = "", categories = []) {
  const text = [url, ...categories.map((category) => `category:${category}`)].join(" ");
  const route = (feed.routes || []).find(([pattern]) => pattern.test(text));
  return route ? route[1] : feed.topic ?? null;
}

/** DEFAULT_FEEDS plus any RSS_FEEDS entries ("topic|url" or "url"), without duplicate URLs. */
export function feedsFromEnv(value = "") {
  const extra = value.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [topic, url] = entry.includes("|") ? entry.split("|", 2) : [null, entry];
    return { topic: topic?.trim() || null, url: url.trim() };
  });
  const seen = new Set();
  return [...DEFAULT_FEEDS, ...extra].filter((feed) => !seen.has(feed.url) && seen.add(feed.url));
}
