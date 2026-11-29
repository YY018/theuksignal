// Google Trends regions offered in the dashboard (code → display name).
export const TREND_COUNTRIES = {
  GB: "United Kingdom",
  US: "United States",
  IN: "India",
  CA: "Canada",
  AU: "Australia",
  IE: "Ireland",
  NZ: "New Zealand",
  ZA: "South Africa",
  NG: "Nigeria",
  PK: "Pakistan",
  AE: "United Arab Emirates",
  SG: "Singapore",
  DE: "Germany",
  FR: "France",
  ES: "Spain",
  IT: "Italy",
  BR: "Brazil",
  MX: "Mexico",
  JP: "Japan",
};

export function countryName(code) {
  return TREND_COUNTRIES[code] || code;
}

// Strips tracking parameters (e.g. ?at_medium=RSS&at_campaign=rss) so caption links stay short.
export function cleanUrl(url = "") {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|at_)/i.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export function shorten(text = "", maxLength = 160) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  if (clean.length <= maxLength) return clean;
  const cut = clean.slice(0, maxLength - 1);
  return `${cut.replace(/\s+\S*$/, "") || cut}…`;
}

/** A short teaser: whole sentences up to `maxLength`, or a shortened first sentence. */
export function summarize(text = "", maxLength = 220) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  const sentences = clean.match(/[^.!?]+[.!?]+["'”’)]*(\s|$)|[^.!?]+$/g) || [clean];
  let summary = "";
  for (const sentence of sentences) {
    const next = `${summary}${sentence}`.trim();
    if (next.length > maxLength) break;
    summary = `${next} `;
  }
  return summary.trim() || shorten(clean, maxLength);
}

// Feed titles like "Technology | The Guardian" → "The Guardian"; "BBC News - Technology" → "BBC News".
export function publisherName(name = "") {
  const pipeParts = String(name).split(" | ");
  const base = pipeParts[pipeParts.length - 1];
  return base.split(" - ")[0].trim();
}

function trendDescription(story, trend) {
  const country = trend.region ? ` in ${countryName(trend.region)}` : "";
  const searches = trend.traffic ? ` with ${trend.traffic} searches` : "";
  const outlets = [...new Set((trend.newsItems || []).slice(1).map((news) => news.source).filter(Boolean))];
  const coverage = outlets.length ? ` Also covered by ${outlets.join(" and ")}.` : "";
  return `"${story.title}" is trending on Google${country}${searches}.${coverage}`;
}

/**
 * The original article to credit and link for a story: headline, short description, publisher and URL.
 * Prefers a news-feed article, then the article Google Trends links for the trend, then X/Reddit posts.
 */
export function storyArticle(story) {
  const sources = story.sources || [];
  const news = sources.find((source) => source.kind === "news");
  if (news) {
    return { headline: story.title, description: news.description || "", sourceName: publisherName(news.name), url: cleanUrl(news.url) };
  }
  const trend = sources.find((source) => source.kind === "google_trends");
  const trendArticle = trend?.newsItems?.[0];
  if (trendArticle) {
    return {
      headline: trendArticle.title,
      description: trendDescription(story, trend),
      sourceName: trendArticle.source || "Google Trends",
      url: cleanUrl(trendArticle.url),
    };
  }
  const best = [...sources].sort((a, b) => (b.engagement || 0) - (a.engagement || 0))[0];
  return {
    headline: story.title,
    description: best?.description || "",
    sourceName: best?.name || "",
    url: best?.url || "",
  };
}
