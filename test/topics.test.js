import test from "node:test";
import assert from "node:assert/strict";
import { buildPostCaption, categorize, createStoryId, isTechnologyTrend, similarity } from "../src/topics.js";

test("categorizes common technology, music, politics and science topics", () => {
  assert.equal(categorize("AI startup unveils a new chip"), "Technology");
  assert.equal(categorize("Band announces a new album tour"), "Music");
  assert.equal(categorize("Election policy debate reaches parliament"), "Politics");
  assert.equal(categorize("NASA research study reports discovery"), "Science");
  assert.equal(isTechnologyTrend("NVIDIA"), true);
  assert.equal(isTechnologyTrend("World Cup final"), false);
});

test("normalizes equivalent headlines to a common story id", () => {
  assert.equal(
    createStoryId("AI startup unveils a new chip", "Technology"),
    createStoryId("AI startup unveils a new chip!", "Technology"),
  );
  assert.ok(similarity("AI startup unveils a new chip", "Startup unveils new AI chip") > 0.6);
});

test("post caption has headline, description, credit with article link, and hashtags", () => {
  const caption = buildPostCaption({
    title: "OpenAI counter-sues Apple over alleged theft of trade secrets",
    category: "Technology",
    sources: [{
      kind: "news",
      name: "Technology | The Guardian",
      url: "https://www.theguardian.com/technology/2026/nov/27/openai?at_medium=RSS&at_campaign=rss",
      description: "The ChatGPT maker accuses the iPhone company of poaching staff.",
    }],
  }, { photo: { photographer: "Jane Doe" } });
  assert.match(caption, /^OpenAI counter-sues Apple/);
  assert.match(caption, /The ChatGPT maker accuses/);
  // Order: headline, description, hashtags, then the credit block last.
  assert.match(caption, /#news #trending #technology #openai[^\n]*\n\n📰 Credit: The Guardian\n🔗 Full article: https:\/\/www\.theguardian\.com\/technology\/2026\/nov\/27\/openai\n📷 Photo: Jane Doe via Pexels \(illustrative, not from the article\)$/);
  assert.ok(caption.length <= 2200);
});

test("detects the sport from headline, publisher and link, and picks a matching photo search", async () => {
  const { categorize, itemContext, sportPhotoQuery } = await import("../src/topics.js");
  const cricket = itemContext({
    kind: "google_trends",
    title: "dhruv jurel",
    url: "https://trends.google.com/trends/explore?geo=GB&q=dhruv",
    newsItems: [{
      title: "Ball by Ball Commentary & Live Score - NZ vs IND, 2nd Test",
      source: "Cricinfo",
      url: "https://www.cricinfo.com/series/x/ball-by-ball-commentary",
    }],
  });
  assert.equal(sportPhotoQuery(cricket), "cricket match");
  assert.equal(categorize(cricket), "Sport");
  assert.equal(sportPhotoQuery("Hornets Announce Starting Lineup https://www.si.com/nba/hornets"), "basketball game");
  assert.equal(sportPhotoQuery("SmackDown results: Gunther & Zayn defeat Owens"), "wrestling ring");
  assert.equal(sportPhotoQuery("OpenAI counter-sues Apple over trade secrets"), null);
  assert.equal(categorize("OpenAI counter-sues Apple over trade secrets"), "Technology");
});

test("UK politics, EU & Russia, Scotland & Ireland, festivals and football are recognised", async () => {
  const { categorizeItem, storyTopics } = await import("../src/topics.js");
  const story = (title, extra = {}) => ({ title, category: "General", sources: [{ kind: "news", title, ...extra }] });
  assert.ok(storyTopics(story("Starmer faces Labour backlash over budget")).has("uk_politics"));
  assert.ok(storyTopics(story("Reform UK leads new poll as Tories slip")).has("uk_politics"));
  assert.ok(storyTopics(story("Putin warns EU over new sanctions package")).has("europe"));
  assert.ok(storyTopics(story("Edinburgh prepares for Hogmanay crowds")).has("celtic"));
  assert.ok(storyTopics(story("Galway arts festival announces line-up")).has("celtic"));
  assert.ok(storyTopics(story("Galway arts festival announces line-up")).has("culture"));
  assert.ok(storyTopics(story("Arsenal top the Premier League after win")).has("football"));
  assert.ok(storyTopics(story("Arsenal win", { topic: "football" })).has("football"));
  assert.equal(categorizeItem({ title: "PM's questions", kind: "news", topic: "uk_politics" }), "Politics");
  assert.equal(categorizeItem({ title: "Holyrood housing row", kind: "news", topic: "celtic" }), "Politics");
  assert.equal(categorizeItem({ title: "Belfast bus route returns", kind: "news", topic: "celtic" }), "Ireland");
});

test("hashtags follow the topic: parties, places, EU and Russia", async () => {
  const caption = buildPostCaption({
    title: "Labour and SNP clash over Scotland budget",
    category: "Politics",
    sources: [{ kind: "news", name: "BBC News", url: "https://bbc.example/1", topic: "uk_politics" }],
  });
  assert.match(caption, /#politics/);
  assert.match(caption, /#ukpolitics #labour #snp #scotland/);
  assert.match(caption, /#uknews/);
});

test("RTÉ articles are routed by RSS category and link section", async () => {
  const { DEFAULT_FEEDS, articleTopic } = await import("../src/feeds.js");
  const rte = DEFAULT_FEEDS.find((feed) => feed.name === "RTÉ News");
  assert.equal(articleTopic(rte, "https://www.rte.ie/news/2026/1129/1-taoiseach/", ["Ireland"]), "celtic");
  assert.equal(articleTopic(rte, "https://www.rte.ie/news/2026/1129/2-un-rapporteur/", ["World"]), null);
  assert.equal(articleTopic(rte, "https://www.rte.ie/news/europe/2026/1129/3-albania/", []), "europe");
  assert.equal(articleTopic(rte, "https://www.rte.ie/sport/soccer/2026/1129/4-match/", []), "football");
});

test("an AI summary replaces the feed description and the credit says it summarises their reporting", () => {
  const caption = buildPostCaption({
    title: "Chip shortage eases",
    category: "Technology",
    summary: "Factories have caught up with demand after two years, and prices for laptops are expected to fall in the spring.",
    sources: [{ kind: "news", name: "BBC News", url: "https://bbc.example/1", description: "Feed text that should not appear." }],
  });
  assert.match(caption, /^Chip shortage eases\n\nFactories have caught up/);
  assert.doesNotMatch(caption, /Feed text/);
  assert.match(caption, /📰 Credit: BBC News \(summary of their reporting\)\n🔗 Full article: https:\/\/bbc\.example\/1$/);
});

test("a very long summary is shortened so the credit block always survives", () => {
  const caption = buildPostCaption({
    title: "Long story", category: "Technology", summary: "word ".repeat(1000),
    sources: [{ kind: "news", name: "BBC News", url: "https://bbc.example/1" }],
  });
  assert.ok(caption.length <= 2200);
  assert.match(caption, /🔗 Full article: https:\/\/bbc\.example\/1$/);
});

test("a multi-paragraph summary keeps its paragraphs; if too long, whole paragraphs are dropped from the end", () => {
  const paragraph = (n) => `Paragraph ${n} ${"explains the story in plain words. ".repeat(8)}`.trim();
  const story = (count) => ({
    title: "Big story", category: "Politics", summary: Array.from({ length: count }, (_, i) => paragraph(i + 1)).join("\n\n"),
    sources: [{ kind: "news", name: "BBC News", url: "https://bbc.example/1" }],
  });
  const five = buildPostCaption(story(5));
  assert.match(five, /^Big story\n\nParagraph 1 [^\n]+\n\nParagraph 2 /);
  assert.match(five, /Paragraph 5 /);
  const huge = buildPostCaption(story(40));
  assert.ok(huge.length <= 2200);
  assert.doesNotMatch(huge, /…/); // trimmed by whole paragraphs, not mid-sentence
  assert.match(huge, /🔗 Full article: https:\/\/bbc\.example\/1$/);
});
