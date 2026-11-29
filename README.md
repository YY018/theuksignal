# Daily Signal

A trend-to-Instagram app that checks configured news feeds, official X trends, Google Trends RSS, and optionally Reddit. It groups similar headlines, scores them using available engagement/corroboration/freshness signals, stores seen source URLs, and generates original text-led JPEG cards.

With valid Instagram credentials and a publicly reachable HTTPS image URL, it automatically publishes six single-image posts a day (UK time), one topic per slot:

| Time | Topic | Sources |
|---|---|---|
| 08:00 | UK politics (Labour, Conservatives, Reform UK, Lib Dems, SNP, …) | BBC Politics, Guardian Politics |
| 10:00 | Football | BBC Football, Guardian Football, RTÉ soccer |
| 12:00 | Trending in the UK (what people search for) | Google Trends |
| 14:00 | EU & Russia | BBC Europe, Guardian EU, Guardian Russia, RTÉ Europe |
| 17:00 | Scotland & Ireland (politics, culture, festivals), then UK culture | BBC Scotland, BBC NI, Guardian Scotland, RTÉ, The Irish Times, BBC Arts, Guardian Culture |
| 20:00 | Tech | BBC Technology, Guardian Technology |

Each slot posts the best fresh story on its topic that has not been posted before. Stories from the topic's own feeds rank before stories that only mention it. The feed list is in `src/feeds.js`; the slots are in `src/scheduler.js`.

Each post has:
- an image: a free stock photo matched to the headline from Pixabay (set `PIXABAY_API_KEY`) or Pexels (`PEXELS_API_KEY`); without a key, a gradient background, with the headline, a short description and "Source: <publisher>";
- a caption: the headline, a one- or two-sentence description, the original publisher's credit with a link to the full article, the photo credit, and hashtags.

For Google Trends stories, the credited article is the news article Google Trends lists for that trend. Choose the Google Trends country in the dashboard (it is saved and overrides `GOOGLE_TRENDS_REGION`). After every refresh (manual or scheduled), the app automatically prepares the top stories (`AUTO_PREPARE_COUNT`, default 5 per schedule track): it picks a photo and builds the post image and caption in the background, so posts are ready before their slot. Use **Preview next post** to see the next post, or **Find a new photo** on any story to choose again.

**Photo agent (optional):** with `ANTHROPIC_API_KEY` set, Claude (`claude-opus-5-5`, low effort) picks each photo. It reads the story and writes concrete stock-photo searches, the app runs them on Pixabay/Pexels, then Claude looks at up to 8 small candidate previews and picks the best fit, or none if every candidate would mislead (wrong sport or place, an unrelated identifiable person, visible text or logos, the wrong tone). The dashboard shows the reason for each pick. Without the key, or if the API call fails, keyword matching is used instead. Expect roughly two short Claude calls per prepared story. Captions edited in the dashboard are kept as written. The Node process must stay running for scheduled posts.

## Important constraints

- Post photos are illustrative Pixabay/Pexels stock images credited on the slide and in the caption, not photos from the news stories. The app does not download or repost news or viral photos/videos. A public post is not automatically licensed for reuse. Only add media for which you have permission or a suitable license.
- Trending and engagement metrics are signals, not proof that a claim is true. Review source links and captions, especially for politics, health, or breaking news. Failed/ambiguous automatic publish attempts are marked `needs_review` and are not retried automatically to reduce duplicate posts.
- Instagram publishing uses Meta's official Graph API and an eligible Instagram professional account. Posting needs `IG_USER_ID`, a valid `IG_ACCESS_TOKEN`, and a publicly reachable HTTPS `PUBLIC_BASE_URL`; Instagram must be able to fetch the generated image.
- Automatic X sourcing needs an official X API bearer token with access to trends and recent search. Google Trends is read from its public RSS feed; set `GOOGLE_TRENDS_REGION=GB` for the United Kingdom.
- Keep this review dashboard behind a private network or HTTPS reverse proxy. Use a long random `DASHBOARD_TOKEN`; do not expose the app publicly without additional access controls.
- X and Reddit API access is optional and subject to their current product access and developer terms. No web scraping is used.

## Run locally

1. Install Node.js 22 or newer.
2. Copy `.env.example` to `.env`, set a random `DASHBOARD_TOKEN` (at least 24 characters), and configure whichever source APIs you have access to.
3. Run `npm install`, `npm test`, and `npm start`.
4. Open `http://localhost:3000` and enter the dashboard token. The status line reports whether X and Instagram auto-publishing are configured.
5. **Refresh trends** fetches stories immediately for review. Automatic publishing only runs at the four scheduled times and only when credentials and an eligible fresh story are available.

The schedule uses `Europe/London` by default, including daylight-saving changes. Change `SCHEDULE_TIME_ZONE` in `.env` to use another IANA time zone; the six local times stay 08:00, 10:00, 12:00, 14:00, 17:00 and 20:00.

## Source configuration

- `RSS_FEEDS`: optional extra RSS/Atom feeds on top of the built-in list in `src/feeds.js`, comma-separated, each as `topic|url` (topics: `uk_politics`, `football`, `europe`, `celtic`, `culture`, `tech`) or a bare URL.
- `X_BEARER_TOKEN`: official X API bearer token. X trends are queried using `X_WOEID` (default worldwide WOEID `1`); the app searches recent English posts for the leading trends.
- `GOOGLE_TRENDS_REGION`: Google Trends RSS region code (default `GB`).
- `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USER_AGENT`: Reddit Data API OAuth credentials. The app reads hot posts from `/r/all`.

When a source is not configured, the app continues with the remaining sources and reports source errors in its logs or refresh response. Source URLs are remembered permanently; similar headlines are grouped with stories updated in the last 30 days.

## Running on GitHub Actions (PC can be off)

`.github/workflows/post.yml` posts from GitHub's free runners instead of this PC. It checks twice an hour around every slot; when a slot is due (UK time, up to 90 minutes late) it:

1. restores the database from the `state` branch (what was already seen and posted),
2. installs Ollama and loads `llama3.2:3b` and `gemma3:4b` (models are cached between runs), so summaries and photo choice cost nothing,
3. collects the news, writes the summary, picks the photo and renders the image,
4. uploads the image to the `media` branch (Instagram fetches it from `raw.githubusercontent.com`),
5. publishes, then saves the database back to the `state` branch.

The `media` and `state` branches are replaced by a single commit each run, so the repository does not grow. Repository secrets needed: `IG_USER_ID`, `IG_ACCESS_TOKEN`, `PIXABAY_API_KEY`. Run it by hand from the Actions tab ("Run workflow"): pick a topic and leave "Dry run" ticked to build a post without publishing. Set `AUTO_POST=off` in this PC's `.env` so the dashboard only previews and posts never go out twice. The repository must be public for free unlimited minutes and for Instagram to fetch the images.

### Reliable 15-minute triggers (cron-job.org)

GitHub's own scheduler is often late or skips runs, so an external timer (cron-job.org, free) also starts the workflow every 15 minutes through the GitHub API. The app's rules (07:00-23:00 UK, at least 13 minutes between posts, 90 a day) make extra or duplicate triggers harmless.

- GitHub token: fine-grained, repository `theuksignal` only, permission **Actions: Read and write** (nothing else).
- cron-job.org job: `POST https://api.github.com/repos/YY018/theuksignal/actions/workflows/post.yml/dispatches`, every 15 minutes, headers `Accept: application/vnd.github+json`, `Authorization: Bearer <token>`, `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`, body `{"ref":"main","inputs":{"dry_run":"false"}}`. GitHub answers `204 No Content` on success.

## Link in bio

Instagram never makes links in captions clickable. With `LINK_PAGE_DIR` set (a local clone of a GitHub Pages repository), the app keeps a "link in bio" page: after every post it rebuilds `index.html` with the latest 30 posts (thumbnail, headline, publisher, clickable link to the original article) and pushes it. Captions then say "Full article: tap the link in our bio" and keep the plain URL for copying. Put the page's address in the Instagram bio. Pushing uses your git credentials (`gh auth setup-git`).

## Instagram API notes

Localhost image URLs are not reachable by Instagram. Before publishing, deploy behind a public HTTPS origin and set `PUBLIC_BASE_URL` to that origin. The generated images are served from `/assets/`. Meta API access, permissions, token lifetime, account eligibility, and publishing limits depend on the Meta app/account setup.
