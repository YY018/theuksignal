import Anthropic from "@anthropic-ai/sdk";
import sharp from "sharp";
import { searchPhotos } from "./photos.js";

const PER_QUERY = 4;

const QUERY_SCHEMA = {
  type: "object",
  properties: { queries: { type: "array", items: { type: "string" } } },
  required: ["queries"],
  additionalProperties: false,
};

const CHOICE_SCHEMA = {
  type: "object",
  properties: {
    choice: { type: "integer", description: "The chosen photo number, or 0 if none is acceptable." },
    reason: { type: "string", description: "One short sentence explaining the choice." },
  },
  required: ["choice", "reason"],
  additionalProperties: false,
};

function storyBrief(story, article, sportHint) {
  return [
    `Headline: ${article.headline}`,
    article.description ? `Summary: ${article.description}` : "",
    article.sourceName ? `Publisher: ${article.sourceName}` : "",
    `Category: ${story.category}`,
    story.sources?.some((source) => source.kind === "google_trends") ? `Search trend: ${story.title}` : "",
    sportHint ? `Detected sport: ${sportHint}` : "",
  ].filter(Boolean).join("\n");
}

function queryPrompt({ story, article, sportHint }) {
  return `You choose background photos for a news Instagram account. The photo only illustrates the topic; it is never presented as the real news photo.

Write 3 search queries for a stock photo site (Pixabay) that would find a fitting photo for this story. Each query is 1-4 plain English words naming things a camera can photograph: objects, places, activities, settings. Leave out people's names, brand names, team names and abstract ideas, because stock sites do not have them. Put the most specific query first and the broadest last.

${storyBrief(story, article, sportHint)}`;
}

function choicePrompt({ story, article, sportHint, count, layout }) {
  return `${layout} These are stock photo candidates, numbered 1 to ${count}, for the background of a news post. Choose the one that best fits the story below. The headline is drawn over the lower part of the photo.

Reject a photo if it would mislead (a different sport, place or event than the story), shows an identifiable person who is not in the story, has visible text, logos or watermarks, or clashes with the story's tone (for example a cheerful photo for a tragedy). If every photo should be rejected, answer 0.

${storyBrief(story, article, sportHint)}`;
}

function cleanQueries(queries) {
  return [...new Set((queries || []).map((query) => String(query).trim().toLowerCase()).filter(Boolean))].slice(0, 3);
}

function toChoice(answer, count) {
  const choice = Number(answer?.choice);
  const index = Number.isInteger(choice) && choice >= 1 && choice <= count ? choice - 1 : -1;
  return { index, reason: String(answer?.reason || "").slice(0, 200) };
}

/** Claude (Anthropic API) backend: separate preview images, one per candidate. */
export function createClaudeMatcher({ apiKey, client = new Anthropic({ apiKey }), model = "claude-opus-5-5" } = {}) {
  async function askJson(content, schema) {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if the model declines, the API retries on a suitable fallback model
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content }],
    });
    if (response.stop_reason === "refusal") throw new Error("Claude declined the photo request.");
    const text = response.content.find((block) => block.type === "text")?.text;
    if (!text) throw new Error(`Claude returned no answer (stop reason: ${response.stop_reason}).`);
    return JSON.parse(text);
  }

  return {
    name: "Claude",
    maxCandidates: 8,
    async suggestQueries(input) {
      const { queries } = await askJson([{ type: "text", text: queryPrompt(input) }], QUERY_SCHEMA);
      return cleanQueries(queries);
    },
    async choosePhoto({ candidates, ...input }) {
      const content = candidates.flatMap((candidate, index) => [
        { type: "text", text: `Photo ${index + 1}` },
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: candidate.preview.toString("base64") } },
      ]);
      content.push({ type: "text", text: choicePrompt({ ...input, count: candidates.length, layout: "" }) });
      return toChoice(await askJson(content, CHOICE_SCHEMA), candidates.length);
    },
  };
}

// Draws up to 6 previews into one numbered 3x2 grid, so a small local model looks at a single image.
const TILE_W = 320;
const TILE_H = 240;
async function contactSheet(previews) {
  const columns = 3;
  const rows = Math.ceil(previews.length / columns);
  const tiles = await Promise.all(previews.map(async (preview, index) => {
    const tile = await sharp(preview).resize(TILE_W, TILE_H, { fit: "cover" }).toBuffer();
    const label = Buffer.from(`<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg">
      <circle cx="32" cy="32" r="28" fill="#000" fill-opacity=".75" stroke="#fff" stroke-width="3"/>
      <text x="32" y="44" text-anchor="middle" fill="#fff" font-size="34" font-family="Arial" font-weight="700">${index + 1}</text>
    </svg>`);
    return [
      { input: tile, left: (index % columns) * TILE_W, top: Math.floor(index / columns) * TILE_H },
      { input: label, left: (index % columns) * TILE_W + 8, top: Math.floor(index / columns) * TILE_H + 8 },
    ];
  }));
  return sharp({ create: { width: columns * TILE_W, height: rows * TILE_H, channels: 3, background: "#ffffff" } })
    .composite(tiles.flat())
    .jpeg({ quality: 80 })
    .toBuffer();
}

/**
 * Local backend using Ollama (https://ollama.com). A text model writes the searches; an optional vision
 * model picks from a numbered contact sheet. Without a vision model, the first search result is used.
 */
export function createOllamaMatcher({
  baseUrl = "http://localhost:11434", textModel, visionModel, fetchImpl = fetch, timeoutMs = 300_000,
} = {}) {
  async function askJson(model, prompt, schema, images) {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        format: schema,
        options: { temperature: 0 },
        keep_alive: "30m", // keep the model loaded between stories instead of reloading it
        messages: [{ role: "user", content: prompt, ...(images ? { images } : {}) }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`Ollama ${model}: ${body.error || `HTTP ${response.status}`}`);
    return JSON.parse(body.message?.content || "{}");
  }

  return {
    name: `Ollama (${[textModel, visionModel].filter(Boolean).join(" + ")})`,
    maxCandidates: 6,
    async suggestQueries(input) {
      const { queries } = await askJson(textModel, queryPrompt(input), QUERY_SCHEMA);
      return cleanQueries(queries);
    },
    async choosePhoto({ candidates, ...input }) {
      if (!visionModel) {
        return { index: 0, reason: `First result for "${candidates[0].query}" (no local vision model set).` };
      }
      const sheet = await contactSheet(candidates.map((candidate) => candidate.preview));
      const prompt = choicePrompt({
        ...input,
        count: candidates.length,
        layout: "The image is a grid of photos; each has its number in a circle in its top-left corner.",
      });
      return toChoice(await askJson(visionModel, prompt, CHOICE_SCHEMA, [sheet.toString("base64")]), candidates.length);
    },
  };
}

async function downloadPreview(candidate, fetchImpl) {
  const response = await fetchImpl(candidate.previewUrl || candidate.imageUrl);
  if (!response.ok) throw new Error(`Preview download returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  return sharp(bytes).resize(384, 384, { fit: "inside" }).jpeg({ quality: 75 }).toBuffer();
}

/**
 * Agent-matched photo for a story. Returns { photo, reason }; photo is null when the model rejects every
 * candidate (a plain background is better than a misleading photo). Throws on model/search failures so
 * the caller can fall back to keyword matching.
 */
export async function matchPhoto({ story, article, sportHint, config, matcher, fetchImpl = fetch }) {
  const queries = await matcher.suggestQueries({ story, article, sportHint });
  if (sportHint && !queries.includes(sportHint)) queries.push(sportHint);
  const limit = matcher.maxCandidates || 8;
  const candidates = [];
  for (const query of queries) {
    if (candidates.length >= limit) break;
    for (const photo of (await searchPhotos({ query, config, fetchImpl })).slice(0, PER_QUERY)) {
      if (candidates.length < limit && !candidates.some((other) => other.id === photo.id)) candidates.push(photo);
    }
  }
  if (!candidates.length) return { photo: null, reason: `No stock photos found for: ${queries.join(", ")}.` };

  const previews = await Promise.allSettled(candidates.map((candidate) => downloadPreview(candidate, fetchImpl)));
  const viewable = candidates
    .map((candidate, index) => ({ ...candidate, preview: previews[index].value }))
    .filter((_, index) => previews[index].status === "fulfilled");
  if (!viewable.length) throw new Error("Could not download any candidate previews.");

  const { index, reason } = await matcher.choosePhoto({ story, article, sportHint, candidates: viewable });
  if (index < 0) return { photo: null, reason: reason || "No candidate fitted the story." };
  const { preview: _unused, ...photo } = viewable[index];
  return { photo: { ...photo, matchedBy: matcher.name, reason }, reason };
}
