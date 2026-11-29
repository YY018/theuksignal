import path from "node:path";
import { countryName, shorten, storyArticle } from "./article.js";
import { createCard } from "./cards.js";
import { downloadPhoto, findPhoto, photoProviderConfigured } from "./photos.js";
import { matchPhoto } from "./matcher.js";
import { MIN_PARAGRAPHS, summarizeStory } from "./summary.js";
import { buildPostCaption, sportPhotoQuery, storyContext } from "./topics.js";

/**
 * Prepares one Instagram post for a story: a 1080x1350 image (stock photo when a Pexels or Pixabay key is set,
 * headline, short description and source credit) plus the caption with the original article link.
 * With an Anthropic key, Claude picks the photo (src/matcher.js); otherwise keyword search is used.
 * The photo choice (including "no photo fits") is cached on the story so retries reuse it; pass
 * `rematch: true` to choose again. A caption edited in the dashboard is kept.
 */
async function choosePhoto({ story, config, fetchImpl, errors, useAgent }) {
  const article = storyArticle(story);
  const sportHint = sportPhotoQuery(storyContext(story));
  if (useAgent && config.photoMatcher) {
    try {
      const { photo, reason } = await matchPhoto({
        story, article, sportHint, config, matcher: config.photoMatcher, fetchImpl,
      });
      // The agent may reject every candidate; a plain background beats a misleading photo.
      return photo ?? { none: true, reason };
    } catch (error) {
      errors.push(`Photo agent for "${story.title}" failed, using keyword match: ${error.message}`);
    }
  }
  return findPhoto({
    title: article.headline,
    category: story.category,
    // Sports headlines rarely name the sport ("NZ vs IND, 2nd Test"), so search for the sport itself.
    preferredQueries: [sportHint].filter(Boolean),
    config,
    fetchImpl,
  });
}

// `useAgent: false` skips the (slow, on a CPU) AI photo agent and uses quick keyword matching instead.
// Publishing and scheduled posts use that, so they never wait for the AI; a photo the background
// preparation already chose is always reused.
export async function buildPost({
  story, config, store, assetsDirectory, fetchImpl = fetch, rematch = false, useAgent = true,
  requireLongSummary = false,
}) {
  const errors = [];
  // Summary written by the AI from the article (background preparation only; never delays publishing).
  // (Re)write the summary if there is none yet, or only an older short one.
  const hasLongSummary = Boolean(story.summary) && story.summary.split(/\n\n+/).length >= MIN_PARAGRAPHS;
  if (useAgent && config.summarizer && !hasLongSummary) {
    try {
      const { summary, paragraphs } = await summarizeStory({ article: storyArticle(story), summarizer: config.summarizer, fetchImpl });
      if (summary && paragraphs >= MIN_PARAGRAPHS) {
        story.summary = summary;
        store.setSummary(story.id, summary);
      }
    } catch (error) {
      errors.push(`Summary for "${story.title}" failed, using the feed description: ${error.message}`);
    }
  }

  // With `requireLongSummary`, a story without a 4-6 paragraph summary is not built at all (no photo work),
  // so the caller can move on to another story.
  const summaryParagraphs = story.summary ? story.summary.split(/\n\n+/).length : 0;
  if (requireLongSummary && summaryParagraphs < MIN_PARAGRAPHS) {
    return { storyId: story.id, summaryOk: false, summaryParagraphs, errors };
  }

  let photo = rematch ? null : story.photo || null;
  let photoBytes = null;
  try {
    if (!photo && photoProviderConfigured(config)) {
      photo = await choosePhoto({ story, config, fetchImpl, errors, useAgent });
      store.setPhoto(story.id, photo);
    }
    if (photo?.none) photo = null;
    if (photo) photoBytes = await downloadPhoto(photo, fetchImpl);
  } catch (error) {
    errors.push(`Photo for "${story.title}": ${error.message}`);
    photo = null;
  }

  const article = storyArticle(story);
  const trend = (story.sources || []).find((source) => source.kind === "google_trends");
  // A new file name per build so browsers and Instagram never get a stale cached image.
  const fileName = `${story.id}-${Date.now().toString(36)}.jpg`;
  await createCard({
    id: story.id,
    title: article.headline,
    description: shorten((story.summary || "").split(/\n\n+/)[0] || article.description, 160),
    sourceName: article.sourceName,
    label: trend?.region ? `Trending in ${countryName(trend.region)}` : "",
    category: story.category,
    outputDirectory: path.resolve(assetsDirectory),
    photo: photoBytes,
    credit: photo ? `Photo: ${photo.photographer} / ${photo.provider || "Pexels"}` : "",
    fileName,
  });
  const imagePath = `/assets/${fileName}`;
  const caption = story.caption_edited ? story.caption : buildPostCaption(story, { photo, linkInBio: Boolean(config.linkInBio) });
  store.setImagePath(story.id, imagePath);
  if (!story.caption_edited) store.setGeneratedCaption(story.id, caption);
  store.markPrepared(story.id, new Date().toISOString());
  return { storyId: story.id, summaryOk: summaryParagraphs >= MIN_PARAGRAPHS, summaryParagraphs, imagePath, caption, article, photo, errors };
}
