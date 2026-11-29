import { buildPost } from "./post.js";
import { SLOTS } from "./scheduler.js";

const TRACKS = SLOTS.map((slot) => slot.track);

/**
 * Builds the photo, image and caption for the stories most likely to be posted next (the top
 * `perTrack` candidates of each schedule track) that have not been prepared yet. Runs one at a time
 * to stay well inside the photo and Claude API rate limits.
 */
export async function prepareTopStories({ config, store, assetsDirectory, perTrack = 5, log = console }) {
  const seen = new Set();
  const result = { prepared: 0, errors: [] };
  for (const track of TRACKS) {
    const stories = store.getPostCandidates(track, perTrack, { region: config.googleTrends?.region });
    for (const story of stories) {
      // Skip stories already prepared, unless they still need a caption summary.
      const needsSummary = Boolean(config.summarizer) && !story.summary;
      if (seen.has(story.id) || (story.prepared_at && !needsSummary)) continue;
      seen.add(story.id);
      try {
        const post = await buildPost({ story, config, store, assetsDirectory });
        result.prepared += 1;
        result.errors.push(...post.errors);
      } catch (error) {
        result.errors.push(`Preparing "${story.title}": ${error.message}`);
      }
    }
  }
  for (const error of result.errors) log.warn(error);
  return result;
}

/** Wraps prepareTopStories so only one run happens at a time; extra requests join the running one. */
export function createBackgroundPreparer(options) {
  let running = null;
  return {
    get running() {
      return Boolean(running);
    },
    start() {
      if (!running) {
        running = prepareTopStories(options)
          .then((result) => {
            options.log?.log?.(`Prepared ${result.prepared} post(s) in the background.`);
            return result;
          })
          .catch((error) => {
            console.error("Background post preparation failed:", error);
            return { prepared: 0, errors: [error.message] };
          })
          .finally(() => {
            running = null;
          });
      }
      return running;
    },
  };
}
