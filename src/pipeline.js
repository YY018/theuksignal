import { collectAll } from "./collectors.js";
import { buildPostCaption, categorizeItem, createStoryId, scoreSources, similarity } from "./topics.js";

function isRecent(item, maxAgeHours = 72) {
  const age = Date.now() - new Date(item.publishedAt).getTime();
  return Number.isFinite(age) && age >= -60_000 && age <= maxAgeHours * 3_600_000;
}

export async function refreshTrends({ config, store, assetsDirectory }) {
  const { items, errors } = await collectAll(config);
  const fresh = items.filter((item) => isRecent(item) && !store.hasSeen(item.url));
  const updated = new Map(store.recentStories(30).map((story) => [story.id, story]));

  for (const item of fresh) {
    const category = categorizeItem(item);
    const similarStory = [...updated.values()].find((story) =>
      story.category === category && similarity(story.title, item.title) >= 0.6,
    );
    if (similarStory) {
      similarStory.sources.push(item);
      similarStory.score = scoreSources(similarStory.sources);
      similarStory.caption = buildPostCaption(similarStory);
      similarStory.updatedAt = new Date().toISOString();
      store.markSeen(item.url, similarStory.id, similarStory.updatedAt);
      store.saveStory(similarStory);
      continue;
    }

    const id = createStoryId(item.title, category);
    const persisted = store.get(id);
    if (persisted) {
      persisted.sources.push(item);
      persisted.score = scoreSources(persisted.sources);
      persisted.caption = buildPostCaption(persisted);
      persisted.updatedAt = new Date().toISOString();
      store.markSeen(item.url, id, persisted.updatedAt);
      store.saveStory(persisted);
      updated.set(id, persisted);
      continue;
    }

    const story = {
      id,
      title: item.title,
      category,
      sources: [item],
      score: scoreSources([item]),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      caption: buildPostCaption({ title: item.title, category, sources: [item] }),
      // The post image is made later (automatically for the top stories, or on publish).
      imagePath: "",
    };
    store.saveStory(story);
    store.markSeen(item.url, id, story.updatedAt);
    updated.set(id, story);
  }

  const maxStories = config.maxStories;
  return { found: items.length, newItems: fresh.length, stories: store.list(maxStories), errors };
}
