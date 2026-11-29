import test from "node:test";
import assert from "node:assert/strict";
import { createOllamaSummarizer, extractArticleText, summarizeStory } from "../src/summary.js";

const paragraph = (n) => `<p>Paragraph ${n} of the article explains what happened in some detail, with enough words to count.</p>`;

test("extracts article paragraphs and skips scripts, navigation and short boilerplate", () => {
  const html = `<html><head><meta property="og:description" content="Meta text"></head><body>
    <nav><p>Home News Sport Weather and other navigation links that are long enough to pass</p></nav>
    <script>var x = "<p>not text</p>";</script>
    <article>${paragraph(1)}${paragraph(2)}<p>Share this</p>${paragraph(3)}</article></body></html>`;
  const text = extractArticleText(html);
  assert.match(text, /^Paragraph 1 .*\nParagraph 2 .*\nParagraph 3 /);
  assert.doesNotMatch(text, /navigation|not text|Share this/);
});

test("falls back to the meta description when the page has no article paragraphs", () => {
  assert.equal(extractArticleText(`<meta property="og:description" content="Short summary &amp; more">`), "Short summary & more");
});

test("reads the article and asks the local model for a summary; uses the feed text if the page is blocked", async () => {
  const prompts = [];
  const fetchImpl = async (url, options) => {
    if (String(url).endsWith("/api/chat")) {
      prompts.push(JSON.parse(options.body).messages[0].content);
      return { ok: true, json: async () => ({ message: { content: JSON.stringify({ summary: "A clear two sentence summary of the story. It explains what happened." }) } }) };
    }
    if (String(url).includes("blocked")) return { ok: false, status: 403 };
    return { ok: true, text: async () => `<article>${paragraph(1)}${paragraph(2)}${paragraph(3)}</article>` };
  };
  const summarizer = createOllamaSummarizer({ model: "llama3.2:3b", fetchImpl });

  const fromPage = await summarizeStory({
    article: { headline: "Headline", url: "https://news.example/ok", description: "" }, summarizer, fetchImpl,
  });
  assert.equal(fromPage.source, "article");
  assert.match(fromPage.summary, /two sentence summary/);
  assert.match(prompts[0], /Paragraph 1 of the article/);

  const fromFeed = await summarizeStory({
    article: { headline: "Headline", url: "https://news.example/blocked", description: "The feed description is long enough to summarise. ".repeat(4) },
    summarizer, fetchImpl,
  });
  assert.equal(fromFeed.source, "feed");
  assert.match(prompts[1], /The feed description/);

  const nothing = await summarizeStory({
    article: { headline: "Headline", url: "https://news.example/blocked", description: "Too short." }, summarizer, fetchImpl,
  });
  assert.deepEqual(nothing, { summary: "", source: "none" });
});

test("summaries that stop mid-sentence are cut back to the last full sentence", async () => {
  const { cleanSummary } = await import("../src/summary.js");
  assert.equal(
    cleanSummary("Ministers face questions over the sacking. The row has sparked accusations of a"),
    "Ministers face questions over the sacking.",
  );
  assert.equal(cleanSummary("A complete summary that ends properly with a full stop."), "A complete summary that ends properly with a full stop.");
  assert.equal(cleanSummary("no full stop anywhere in this rather long fragment of text"), "");
  assert.equal(cleanSummary("Tags removed. #news #uk"), "");
});
