import Anthropic from "@anthropic-ai/sdk";

// Identify honestly: several publishers refuse requests that pretend to be a browser.
const USER_AGENT = "DailySignal/1.0 (news summary for Instagram; links back to the article)";
const MAX_ARTICLE_CHARS = 6000;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: { paragraphs: { type: "array", items: { type: "string" }, minItems: 4, maxItems: 6 } },
  required: ["paragraphs"],
  additionalProperties: false,
};
const MAX_PARAGRAPHS = 6;
export const MIN_PARAGRAPHS = 4; // a description needs at least this many good paragraphs
const MIN_SOURCE_CHARS = 500; // less source text than this cannot honestly fill 4 paragraphs
const ATTEMPTS = 3;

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

function summaryPrompt(headline, text, retryNote = "") {
  return `Write the description for an Instagram news post about this article.

Rules (follow every one):
- Write between 4 and 6 paragraphs. Never fewer than 4.
- Each paragraph is 2 or 3 complete sentences (about 30 to 60 words) and makes sense on its own.
- Paragraph order: what happened; the key details and who is involved; the background; what happens next.
- Use only facts stated in the article. If a detail is not in the article, leave it out. Never invent names, numbers, quotes or results.
- Use your own words; do not copy sentences from the article.
- Neutral and factual: no opinions, no speculation, no questions to the reader.
- No hashtags, no emojis, no links, no headings, and do not repeat the headline word for word.${retryNote}

Headline: ${headline}

Article:
${text}`;
}

// Tidies one paragraph and cuts it back to its last complete sentence, so a caption never ends
// mid-sentence if the model stopped early. Fragments (starting mid-sentence, too short) are dropped.
export function cleanSummary(summary) {
  let text = String(summary || "").replace(/\s+/g, " ").replace(/#\S+/g, "").trim().slice(0, 600);
  const lastStop = Math.max(text.lastIndexOf(". "), text.lastIndexOf("! "), text.lastIndexOf("? "));
  if (!/[.!?]["'”’)]?$/.test(text)) text = lastStop > 0 ? text.slice(0, lastStop + 1) : "";
  if (!/^["'“‘(]?[\p{Lu}\p{N}]/u.test(text)) return ""; // starts mid-sentence: a fragment
  return text.length >= 40 ? text : "";
}

/**
 * The paragraphs from the model's JSON answer. If the answer was cut off (output limit), the complete
 * paragraphs before the cut are still used.
 */
export function parseParagraphs(content) {
  try {
    return JSON.parse(content || "{}").paragraphs || [];
  } catch {
    const list = String(content || "").split(/"paragraphs"\s*:\s*\[/)[1] || "";
    return [...list.matchAll(/"((?:[^"\\]|\\.)*)"\s*[,\]]/g)].map((match) => {
      try {
        return JSON.parse(`"${match[1]}"`);
      } catch {
        return "";
      }
    });
  }
}

const paragraphCount = (summary) => (summary ? summary.split("\n\n").length : 0);

// Asks up to ATTEMPTS times until the answer has at least MIN_PARAGRAPHS good paragraphs; returns the best.
async function withRetries(ask) {
  let best = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const note = attempt === 1 ? "" : `\n- Your previous answer had only ${paragraphCount(best)} usable paragraph(s). Write between 4 and 6 complete paragraphs this time.`;
    let summary = "";
    try {
      summary = cleanParagraphs(parseParagraphs(await ask(note, attempt)));
    } catch (error) {
      if (attempt === ATTEMPTS && !best) throw error;
    }
    if (paragraphCount(summary) > paragraphCount(best)) best = summary;
    if (paragraphCount(best) >= MIN_PARAGRAPHS) break;
  }
  return best;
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
      return withRetries(async (retryNote, attempt) => {
        const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            format: SUMMARY_SCHEMA,
            // A higher output limit avoids cut-off answers; the repeat penalty stops run-on paragraphs.
            options: { temperature: attempt === 1 ? 0.2 : 0.4, num_predict: 1600, num_ctx: 8192, repeat_penalty: 1.15 },
            keep_alive: "30m",
            messages: [{ role: "user", content: summaryPrompt(headline, text, retryNote) }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(`Ollama ${model}: ${body.error || `HTTP ${response.status}`}`);
        return body.message?.content;
      });
    },
  };
}

/** Claude summariser (Anthropic API), used when there is no local model but an API key is set. */
export function createClaudeSummarizer({ apiKey, client = new Anthropic({ apiKey }), model = "claude-opus-5-5" } = {}) {
  return {
    name: "Claude",
    async summarize({ headline, text }) {
      return withRetries(async (retryNote) => {
        const response = await client.beta.messages.create({
          model,
          max_tokens: 4000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "low", format: { type: "json_schema", schema: SUMMARY_SCHEMA } },
          messages: [{ role: "user", content: summaryPrompt(headline, text, retryNote) }],
        });
        if (response.stop_reason === "refusal") throw new Error("Claude declined to summarise.");
        return response.content.find((block) => block.type === "text")?.text;
      });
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
  // Too little to work from: 4-6 paragraphs would have to be invented, so there is no summary.
  if (text.length < MIN_SOURCE_CHARS) return { summary: "", source: "none", paragraphs: 0 };
  const summary = await summarizer.summarize({ headline: article.headline, text });
  return { summary, source: summary ? source : "none", paragraphs: paragraphCount(summary) };
}
