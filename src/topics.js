import { countryName, storyArticle, summarize } from "./article.js";
import { createHash } from "node:crypto";

const TECH_TREND_PATTERN = /\b(tech|technology|ai|artificial intelligence|software|startup|chip|robot|cyber|ceo|developer|computer|phone|app|nvidia|openai|chatgpt|claude|gemini|google|apple|microsoft|meta|tesla|spacex|xai|amazon|samsung|intel|amd|qualcomm|deepmind)\b/i;

// Specific sports first; each has a hashtag and a stock-photo search that shows that sport.
const SPORTS = [
  { tag: "wrestling", photo: "wrestling ring", pattern: /\b(wwe|smackdown|wrestlemania|aew|wrestling|wrestler)\b/i },
  { tag: "cricket", photo: "cricket match", pattern: /\b(cricket|cricinfo|wicket|wickets|innings|odi|t20|ipl|bcci|ashes|test match|\d+(st|nd|rd|th) test)\b/i },
  { tag: "f1", photo: "formula racing car", pattern: /\b(f1|formula 1|formula one|grand prix|motogp)\b/i },
  { tag: "basketball", photo: "basketball game", pattern: /\b(nba|wnba|basketball)\b/i },
  { tag: "nfl", photo: "american football", pattern: /\b(nfl|super bowl|touchdown|american football|college football|ncaa|quarterback)\b/i },
  { tag: "baseball", photo: "baseball game", pattern: /\b(mlb|baseball)\b/i },
  { tag: "football", photo: "football stadium", pattern: /\b(football|soccer|premier league|champions league|la liga|serie a|bundesliga|fifa|uefa|efl|fa cup|striker|goalkeeper)\b/i },
  { tag: "tennis", photo: "tennis court", pattern: /\b(tennis|wimbledon|atp|wta|grand slam)\b/i },
  { tag: "golf", photo: "golf course", pattern: /\b(golf|pga|ryder cup)\b/i },
  { tag: "rugby", photo: "rugby match", pattern: /\b(rugby|six nations)\b/i },
  { tag: "boxing", photo: "boxing ring", pattern: /\b(boxing|boxer|ufc|mma|heavyweight)\b/i },
  { tag: "athletics", photo: "athletics track", pattern: /\b(olympic|olympics|marathon|athletics|sprinter)\b/i },
  { tag: "cycling", photo: "cycling race", pattern: /\b(tour de france|cycling|cyclist)\b/i },
];
const GENERIC_SPORT_PATTERN = /\b(sport|sports|match|fixture|league|cup|championship|tournament|vs|playoffs?|score|stadium)\b/i;

/** The sport a story is about, judged from its headline, descriptions, publishers and links. */
export function detectSport(text) {
  return SPORTS.find((sport) => sport.pattern.test(text)) ?? null;
}

/** Search text for a stock photo of the right sport, or null when the story is not about sport. */
export function sportPhotoQuery(text) {
  const sport = detectSport(text);
  if (sport) return sport.photo;
  return GENERIC_SPORT_PATTERN.test(text) ? "stadium crowd" : null;
}

/** Everything known about one collected item, for categorising (not the "Google Trends" label/URL). */
export function itemContext(item) {
  return [
    item.title,
    item.description,
    item.kind === "google_trends" ? "" : `${item.name || ""} ${item.url || ""}`,
    ...(item.newsItems || []).map((news) => `${news.title} ${news.source} ${news.url}`),
  ].filter(Boolean).join(" ");
}

export function storyContext(story) {
  return [story.title, ...(story.sources || []).map(itemContext)].join(" ");
}

// UK-specific parties, people and institutions only: "prime minister" or "MPs" alone also match other countries.
const UK_POLITICS_PATTERN = /\b(labour|conservatives?|tory|tories|reform uk|lib ?dems?|liberal democrats?|snp|plaid cymru|green party|sinn f[ée]in|dup|ukip|starmer|badenoch|farage|reeves|ed davey|swinney|westminster|downing street|whitehall|house of commons|house of lords|home secretary|holyrood|stormont|senedd|uk government|british government)\b/i;
const EUROPE_PATTERN = /\b(eu|european union|brussels|european commission|von der leyen|russia|russian|russians|putin|kremlin|moscow|ukraine|ukrainian|zelensk(y|yy|iy)|nato)\b/i;
const SCOTLAND_PATTERN = /\b(scotland|scottish|scots|edinburgh|glasgow|aberdeen|dundee|inverness|highlands?|holyrood|snp|hogmanay|burns night)\b/i;
const IRELAND_PATTERN = /\b(ireland|irish|dublin|belfast|cork|galway|derry|stormont|taoiseach|d[áa]il|sinn f[ée]in|dup|gaelic|gaeilge|st patrick'?s)\b/i;
const FESTIVAL_PATTERN = /\b(festivals?|fringe|carnival|parade|ceilidh|hogmanay|burns night|st patrick'?s|eisteddfod|concert|gig|exhibition|theatre|celebrations?)\b/i;

// The six posting topics (schedule tracks). Feed topics map onto these; "culture" feeds fill the
// Scotland & Ireland slot when it has no Scottish/Irish story.
export const TOPICS = {
  uk_politics: { label: "UK politics", category: "Politics" },
  football: { label: "Football", category: "Football" },
  google_trends: { label: "Trending in the UK", category: null },
  europe: { label: "EU & Russia", category: "World" },
  celtic: { label: "Scotland & Ireland", category: null },
  tech: { label: "Tech", category: "Technology" },
  culture: { label: "Culture & festivals", category: "Culture" },
};

const CATEGORY_RULES = [
  ["Technology", TECH_TREND_PATTERN],
  ["Football", { test: (text) => detectSport(text)?.tag === "football" }],
  ["Sport", { test: (text) => Boolean(detectSport(text)) || GENERIC_SPORT_PATTERN.test(text) }],
  ["Politics", UK_POLITICS_PATTERN],
  ["World", EUROPE_PATTERN],
  ["Politics", /\b(politic\w*|election|president|minister|government|parliament|congress|policy|vote|senator)\b/i],
  ["Culture", FESTIVAL_PATTERN],
  ["Music", /\b(music|singer|album|song|band|tour|grammy|spotify|rapper)\b/i],
  ["Entertainment", /\b(actor|actress|celebrity|film|movie|tv|television|award|netflix|hollywood)\b/i],
  ["Science", /\b(science|research|study|space| nasa |climate|health|discovery|scientist|medical)\b/i],
];

export function categorize(title) {
  return CATEGORY_RULES.find(([, pattern]) => pattern.test(` ${title} `))?.[0] ?? "General";
}

/** Category for a newly collected item: its feed's topic decides, else keywords. */
export function categorizeItem(item) {
  const context = itemContext(item);
  const fromTopic = TOPICS[item.topic]?.category;
  if (fromTopic) return fromTopic;
  if (item.topic === "celtic") {
    const keyword = categorize(context);
    if (keyword !== "General") return keyword;
    if (SCOTLAND_PATTERN.test(context)) return "Scotland";
    if (IRELAND_PATTERN.test(context)) return "Ireland";
  }
  return categorize(context);
}

/** Posting topics given by a story's feeds (more reliable than keywords). */
export function feedTopics(story) {
  return new Set((story.sources || []).map((source) => source.topic).filter(Boolean));
}

/** Every posting topic a story fits: its feeds' topics plus topics found in its text. */
export function storyTopics(story) {
  const context = storyContext(story);
  const topics = new Set((story.sources || []).map((source) => source.topic).filter(Boolean));
  if (story.sources?.some((source) => source.kind === "google_trends")) topics.add("google_trends");
  if (story.category === "Technology") topics.add("tech");
  if (UK_POLITICS_PATTERN.test(context)) topics.add("uk_politics");
  if (EUROPE_PATTERN.test(context)) topics.add("europe");
  if (detectSport(context)?.tag === "football") topics.add("football");
  if (SCOTLAND_PATTERN.test(context) || IRELAND_PATTERN.test(context)) topics.add("celtic");
  if (FESTIVAL_PATTERN.test(context)) topics.add("culture");
  return topics;
}

// Extra hashtags for the topics people follow.
const TOPIC_HASHTAGS = [
  ["ukpolitics", UK_POLITICS_PATTERN],
  ["labour", /\b(labour|starmer|reeves)\b/i],
  ["conservatives", /\b(conservatives?|tory|tories|badenoch)\b/i],
  ["reformuk", /\b(reform uk|farage)\b/i],
  ["snp", /\bsnp\b/i],
  ["libdems", /\b(lib ?dems?|liberal democrats?)\b/i],
  ["scotland", SCOTLAND_PATTERN],
  ["ireland", IRELAND_PATTERN],
  ["eu", /\b(eu|european union|brussels|european commission|von der leyen)\b/i],
  ["russia", /\b(russia|russian|putin|kremlin|moscow)\b/i],
  ["ukraine", /\b(ukraine|ukrainian|zelensk(y|yy|iy))\b/i],
  ["festival", /\b(festivals?|fringe|carnival|hogmanay|st patrick'?s|burns night)\b/i],
];

function topicHashtags(story, article) {
  const text = `${article.headline} ${article.description} ${storyContext(story)}`;
  return TOPIC_HASHTAGS.filter(([, pattern]) => pattern.test(text)).map(([tag]) => tag);
}

export function isTechnologyTrend(title) {
  return TECH_TREND_PATTERN.test(title);
}

function normalizedTokens(title) {
  return new Set(
    title
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((token) => token.length > 1 && !STOP_WORDS.has(token)),
  );
}

const STOP_WORDS = new Set([
  "about", "after", "again", "amid", "from", "have", "into", "over", "says",
  "that", "their", "there", "these", "this", "with", "will", "what", "when",
  "where", "which", "who", "why", "you",
]);

// Extra words that make poor stock-photo searches. Kept separate from STOP_WORDS so story ids stay stable.
const PHOTO_STOP_WORDS = new Set([
  "the", "and", "for", "are", "was", "were", "has", "had", "its", "but", "not", "can", "could",
  "would", "should", "may", "might", "new", "now", "how", "than", "they", "them", "his", "her",
  "our", "out", "off", "set", "get", "gets", "got", "say", "said", "just", "more", "most",
  "first", "last", "year", "years", "day", "days", "week", "live", "latest", "news", "update",
  "updates", "report", "reports", "experts", "believe", "being", "been", "vs",
]);

export function photoQuery(title, maxWords = 4) {
  return [...normalizedTokens(title)]
    .filter((token) => token.length > 2 && !/^\d+$/.test(token) && !PHOTO_STOP_WORDS.has(token))
    .slice(0, maxWords)
    .join(" ");
}

export function similarity(left, right) {
  const a = normalizedTokens(left);
  const b = normalizedTokens(right);
  if (!a.size || !b.size) return 0;
  const shared = [...a].filter((token) => b.has(token)).length;
  return shared / new Set([...a, ...b]).size;
}

export function createStoryId(title, category) {
  return createHash("sha256")
    .update(`${category}:${[...normalizedTokens(title)].sort().join(" ")}`)
    .digest("hex")
    .slice(0, 20);
}

export function scoreSources(sources) {
  const engagement = sources.reduce((sum, source) => sum + (source.engagement || 0), 0);
  const socialSources = new Set(sources.filter((s) => s.kind !== "news").map((s) => s.kind)).size;
  const ageHours = Math.max(0, Math.min(
    ...sources.map((s) => (Date.now() - new Date(s.publishedAt).getTime()) / 3_600_000 || 0),
  ));
  const freshness = Math.max(0, 24 - ageHours);
  const influencerSignal = sources.reduce(
    (sum, source) => sum + Math.min(5, Math.log10(1 + (source.authorFollowers || 0))) +
      (source.authorVerified ? 2 : 0),
    0,
  );
  return Math.round((
    Math.log1p(engagement) * 3 + socialSources * 8 + sources.length * 2 +
    freshness + influencerSignal
  ) * 100) / 100;
}

const NOT_NAMES = new Set(["The", "This", "That", "What", "How", "Why", "When", "Where", "Who", "And", "But", "Live", "New", "No", "Mr", "Mrs", "Ms", "Dr"]);

// Likely names in a sentence-case headline, e.g. "OpenAI", "Apple", "AI", "Tate", "Modern".
// Title Case headlines ("Ball by Ball Commentary & Live Score") give no signal, so they return nothing.
function properNames(headline) {
  const words = headline.split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/['’]s$/u, ""))
    .filter(Boolean);
  const capitalised = words.filter((word) => /^\p{Lu}/u.test(word));
  if (words.length >= 4 && capitalised.length / words.length > 0.6) return [];
  const isName = (word, index) => {
    if (NOT_NAMES.has(word) || !/^\p{Lu}[\p{L}\p{N}]+$/u.test(word)) return false;
    // The first word is capitalised anyway; keep it only if it looks like a brand or acronym (OpenAI, AI).
    return index > 0 || /\p{Lu}/u.test(word.slice(1));
  };
  // Consecutive names become one tag: "Black Friday" -> BlackFriday, "Costa Rica" -> CostaRica.
  const names = [];
  let run = [];
  words.forEach((word, index) => {
    if (isName(word, index) && run.length < 3) {
      run.push(word);
    } else {
      if (run.length) names.push(run.join(""));
      run = isName(word, index) ? [word] : [];
    }
  });
  if (run.length) names.push(run.join(""));
  return names;
}

/**
 * Up to 10 hashtags: #news #trending, the category, the trend's country, the trend term itself
 * (e.g. #dhruvjurel), then names from the headline.
 */
export function hashtagsFor(story, article = storyArticle(story)) {
  const trend = (story.sources || []).find((source) => source.kind === "google_trends");
  const names = properNames(article.headline);
  const tags = [
    "news",
    "trending",
    story.category !== "General" ? story.category : "",
    trend?.region ? countryName(trend.region) : "",
    detectSport(storyContext(story))?.tag ?? "",
    ...topicHashtags(story, article).slice(0, 4),
    trend && story.title.length <= 30 ? story.title : "",
    ...names.slice(0, 4),
    "uknews",
  ];
  return [...new Set(tags.map((tag) => tag.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean))]
    .slice(0, 12)
    .map((tag) => `#${tag}`)
    .join(" ");
}

/**
 * Caption for a single post: headline, short description, credit to the original publisher with the
 * article link, optional photo credit, and hashtags. Capped at Instagram's 2,200 characters.
 */
export function buildPostCaption(story, { photo = null, linkInBio = false } = {}) {
  const article = storyArticle(story);
  // Prefer the AI summary written from the article itself; else the feed's own short description.
  const description = story.summary
    || (article.description && article.description !== article.headline ? summarize(article.description, 220) : "");
  const credit = [
    article.sourceName ? `📰 Credit: ${article.sourceName}${story.summary ? " (summary of their reporting)" : ""}` : "",
    // Instagram never makes caption links clickable, so point to the bio link and keep a copyable URL.
    article.url && linkInBio ? `🔗 Full article: tap the link in our bio\n${article.url}` : "",
    article.url && !linkInBio ? `🔗 Full article: ${article.url}` : "",
    photo ? `📷 Photo: ${photo.photographer} via ${photo.provider || "Pexels"} (illustrative, not from the article)` : "",
  ].filter(Boolean).join("\n");
  const hashtags = hashtagsFor(story, article);
  // Keep the credit block whole at the end; shorten the summary if the caption would be too long.
  const fixed = `${article.headline}\n\n\n\n${hashtags}\n\n${credit}`.length;
  const room = Math.max(0, 2200 - fixed);
  const paragraphs = description.split(/\n\n+/);
  while (paragraphs.length > 1 && paragraphs.join("\n\n").length > room) paragraphs.pop();
  let body = paragraphs.join("\n\n");
  if (body.length > room) body = `${body.slice(0, Math.max(0, room - 1))}…`;
  return [article.headline, body, hashtags, credit].filter(Boolean).join("\n\n");
}
