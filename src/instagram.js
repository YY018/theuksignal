/**
 * Public URL for a post image. Keeps any path in the base URL, e.g. a GitHub raw base like
 * https://raw.githubusercontent.com/owner/repo/media/ + "/assets/x.jpg".
 */
export function publicImageUrl(imagePath, baseUrl) {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(imagePath.replace(/^\/+/, ""), base).toString();
}

function assertConfigured(config) {
  if (!config.igUserId || !config.igAccessToken) {
    throw new Error("Instagram publishing is not configured. Set IG_USER_ID and IG_ACCESS_TOKEN.");
  }
  if (!config.publicBaseUrl?.startsWith("https://")) {
    throw new Error("Set PUBLIC_BASE_URL to the public HTTPS address serving generated images.");
  }
}

async function graphPost(url, params, label, fetchImpl) {
  const response = await fetchImpl(url, { method: "POST", body: new URLSearchParams(params) });
  const body = await response.json();
  if (!response.ok || !body.id) {
    throw new Error(`${label} failed: ${body.error?.message || response.status}`);
  }
  return body.id;
}

async function waitUntilReady(containerId, config, fetchImpl, { attempts = 10, delayMs = 3_000 } = {}) {
  const url = `https://graph.facebook.com/${config.metaGraphVersion}/${containerId}?` +
    new URLSearchParams({ fields: "status_code", access_token: config.igAccessToken });
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = await fetchImpl(url);
    const body = await response.json();
    if (body.status_code === "FINISHED") return;
    if (body.status_code === "ERROR" || body.status_code === "EXPIRED") {
      throw new Error(`Instagram container ${containerId} status: ${body.status_code}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error(`Instagram container ${containerId} was not ready in time.`);
}

async function publishContainer(containerId, config, fetchImpl) {
  const baseUrl = `https://graph.facebook.com/${config.metaGraphVersion}/${config.igUserId}`;
  return graphPost(`${baseUrl}/media_publish`, {
    creation_id: containerId,
    access_token: config.igAccessToken,
  }, "Instagram publish", fetchImpl);
}

/** Publishes one image post with its caption and returns the Instagram media id. */
export async function publishPost({ imagePath, caption, config, fetchImpl = fetch, pollDelayMs }) {
  assertConfigured(config);
  const baseUrl = `https://graph.facebook.com/${config.metaGraphVersion}/${config.igUserId}`;
  const containerId = await graphPost(`${baseUrl}/media`, {
    image_url: publicImageUrl(imagePath, config.publicBaseUrl),
    caption,
    access_token: config.igAccessToken,
  }, "Instagram media container", fetchImpl);
  await waitUntilReady(containerId, config, fetchImpl, pollDelayMs === undefined ? {} : { delayMs: pollDelayMs });
  return publishContainer(containerId, config, fetchImpl);
}
