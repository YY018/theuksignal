import Anthropic from "@anthropic-ai/sdk";

// Identify honestly: several publishers refuse requests that pretend to be a browser.
const USER_AGENT = "DailySignal/1.0 (news summary for Instagram; links back to the article)";
const MAX_ARTICLE_CHARS = 6000;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: { paragraphs: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 6 } },
  required: ["paragraphs"],
  additionalProperties: false,
};
const MAX_PARAGRAPHS = 6;

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&rsquo;|&#8217;/g, "'")
    .replace(/&lsquo;|&#8216;/g, "'").replace(/&ldquo;|&rdquo;|&#822[01];/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&mdash;|&#8212;/g, "—").replace(/&ndash;|&#8211;/g, "–").replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/** Main readable text of an article page: its paragraphs (from <article> when present), else meta description. */
export function extractArticleText(html) {
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(nav|footer|aside|figure|form)[\s\S]*?<\/\1>/gi, " ");
  const articleMatch = body.match(/<article[\s\S]*?<\/article>/i);
  const scope = articleMatch ? articleMatch[0] : body;
  const paragraphs = [...scope.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => decodeEntities(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
    .filter((text) => text.length >= 60 && !/^(sign up|subscribe|follow us|share this|copyright|©)/i.test(text));
  const text = paragraphs.join("\n").slice(0, MAX_ARTICLE_CHARS);
  if (text.length >= 200) return text;
  const meta = html.match(/<meta[^>]+(?:property|name)=["'](?:og:description|description)["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:description|description)["']/i);
  return meta ? decodeEntities(meta[1]).trim() : text;
}

export async function fetchArticleText(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`article page returned HTTP ${response.status}`);
  return extractArticleText(await response.text());
}

function summaryPrompt(headline, text) {
  return `Write the description for an Instagram news post about this article.

Rules:
- Write 5 or 6 short paragraphs (at least 3), each 1 to 3 sentences, about 180-280 words in total.
- Start with what happened, then the key details and who is involved, then the background, and end with what happens next.
- If the article is short, write fewer paragraphs (but at least 3 if possible) rather than inventing details.
- Use your own words; do not copy sentences from the article.
- Neutral and factual: only facts stated in the article, no opinions, no speculation.
- No hashtags, no emojis, no links, no headings, and do not repeat the headline word for word.

Headline: ${headline}

Article:
${text}`;
}

// Tidies one paragraph and cuts it back to its last complete sentence, so a caption never ends
// mid-sentence if the model stopped early.
export function cleanSummary(summary) {
  let text = String(summary || "").replace(/\s+/g, " ").replace(/#\S+/g, "").trim().slice(0, 600);
  const lastStop = Math.max(text.lastIndexOf(". "), text.lastIndexOf("! "), text.lastIndexOf("? "));
  if (!/[.!?]["'”’)]?$/.test(text)) text = lastStop > 0 ? text.slice(0, lastStop + 1) : "";
  return text.length >= 40 ? text : "";
}

/** Cleans the model's paragraphs and joins them with blank lines (the caption's paragraph breaks). */
export function cleanParagraphs(paragraphs) {
  const list = (Array.isArray(paragraphs) ? paragraphs : [paragraphs])
    .flatMap((paragraph) => String(paragraph || "").split(/\n\s*\n/))
    .map(cleanSummary)
    .filter(Boolean)
    .slice(0, MAX_PARAGRAPHS);
  return list.join("\n\n");
}

/** Local summariser using an Ollama text model. */
export function createOllamaSummarizer({ baseUrl = "http://localhost:11434", model, fetchImpl = fetch, timeoutMs = 300_000 } = {}) {
  return {
    name: `Ollama (${model})`,
    async summarize({ headline, text }) {
      const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          format: SUMMARY_SCHEMA,
          options: { temperature: 0.2, num_predict: 1000, num_ctx: 8192 },
          keep_alive: "30m",
          messages: [{ role: "user", content: summaryPrompt(headline, text) }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(`Ollama ${model}: ${body.error || `HTTP ${response.status}`}`);
      return cleanParagraphs(JSON.parse(body.message?.content || "{}").paragraphs);
    },
  };
}

/** Claude summariser (Anthropic API), used when there is no local model but an API key is set. */
export function createClaudeSummarizer({ apiKey, client = new Anthropic({ apiKey }), model = "claude-opus-5-5" } = {}) {
  return {
    name: "Claude",
    async summarize({ headline, text }) {
      const response = await client.beta.messages.create({
        model,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SUMMARY_SCHEMA } },
        messages: [{ role: "user", content: summaryPrompt(headline, text) }],
      });
      if (response.stop_reason === "refusal") throw new Error("Claude declined to summarise.");
      const answer = response.content.find((block) => block.type === "text")?.text;
      return cleanParagraphs(JSON.parse(answer || "{}").paragraphs);
    },
  };
}

/**
 * Reads the article and asks the model for a short summary in its own words. When the page cannot be
 * read (paywall, blocked, no article link), it summarises the feed's own description instead, if that is
 * long enough. Returns "" when there is nothing worth summarising.
 */
export async function summarizeStory({ article, summarizer, fetchImpl = fetch }) {
  let text = "";
  let source = "article";
  if (article.url && !/trends\.google\./.test(article.url)) {
    try {
      text = await fetchArticleText(article.url, fetchImpl);
    } catch {
      text = "";
    }
  }
  if (text.length < 200 && (article.description || "").length >= 120) {
    text = article.description;
    source = "feed";
  }
  if (text.length < 120) return { summary: "", source: "none" };
  const summary = await summarizer.summarize({ headline: article.headline, text });
  return { summary, source: summary ? source : "none" };
}
