import { photoQuery } from "./topics.js";

// Free stock-photo providers, tried in this order when their API key is configured.
const PROVIDERS = [
  {
    name: "Pexels",
    configKey: "pexelsApiKey",
    async search({ query, apiKey, fetchImpl }) {
      const params = new URLSearchParams({ query, per_page: "15", orientation: "portrait" });
      const response = await fetchImpl(`https://api.pexels.com/v1/search?${params}`, {
        headers: { Authorization: apiKey },
      });
      if (!response.ok) throw new Error(`Pexels search returned HTTP ${response.status}`);
      const body = await response.json();
      return (body.photos || []).map((photo) => ({
        id: `pexels-${photo.id}`,
        imageUrl: photo.src?.large2x || photo.src?.large || photo.src?.original,
        previewUrl: photo.src?.medium || photo.src?.large,
        photographer: photo.photographer || "Unknown",
        pageUrl: photo.url,
      }));
    },
  },
  {
    name: "Pixabay",
    configKey: "pixabayApiKey",
    async search({ query, apiKey, fetchImpl }) {
      const params = new URLSearchParams({
        key: apiKey, q: query.slice(0, 100), image_type: "photo", safesearch: "true", per_page: "20",
      });
      const response = await fetchImpl(`https://pixabay.com/api/?${params}`);
      if (!response.ok) throw new Error(`Pixabay search returned HTTP ${response.status}`);
      const body = await response.json();
      return (body.hits || []).map((photo) => ({
        id: `pixabay-${photo.id}`,
        imageUrl: photo.largeImageURL || photo.webformatURL,
        previewUrl: photo.webformatURL || photo.largeImageURL,
        photographer: photo.user || "Unknown",
        pageUrl: photo.pageURL,
      }));
    },
  },
];

export function photoProviderConfigured(config) {
  return PROVIDERS.some((provider) => config[provider.configKey]);
}

/** Runs one search on the first configured provider; each result is tagged with the provider name. */
export async function searchPhotos({ query, config, fetchImpl = fetch }) {
  const provider = PROVIDERS.find((candidate) => config[candidate.configKey]);
  if (!provider) return [];
  const photos = await provider.search({ query, apiKey: config[provider.configKey], fetchImpl });
  return photos.filter((photo) => photo.imageUrl).map((photo) => ({ ...photo, provider: provider.name, query }));
}

/**
 * Finds a licensed stock photo for a headline using the first configured provider (Pexels, then Pixabay).
 * Tries `preferredQueries` first (e.g. "cricket match"), then the headline keywords, a shorter query,
 * and finally the category. Returns metadata only.
 */
export async function findPhoto({
  title, category, config, preferredQueries = [], excludeIds = new Set(), fetchImpl = fetch,
}) {
  const provider = PROVIDERS.find((candidate) => config[candidate.configKey]);
  if (!provider) return null;
  const queries = [...new Set([
    ...preferredQueries,
    photoQuery(title),
    photoQuery(title, 2),
    category && category !== "General" ? category : "news",
  ].filter(Boolean))];
  for (const query of queries) {
    const photos = await provider.search({ query, apiKey: config[provider.configKey], fetchImpl });
    const photo = photos.find((candidate) => candidate.imageUrl && !excludeIds.has(candidate.id));
    if (photo) return { ...photo, provider: provider.name, query };
  }
  return null;
}

export async function downloadPhoto(photo, fetchImpl = fetch) {
  const response = await fetchImpl(photo.imageUrl);
  if (!response.ok) throw new Error(`Photo download returned HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
