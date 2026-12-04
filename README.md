# Hype — AI podcast clips

Paste a podcast RSS feed. Hype transcribes the episodes, an LLM picks the best moments, and they are cut into 30–60 s clips with subtitles. The clips go into a social feed, and each one links back to the exact minute of the full episode.

> Portfolio project, built phase by phase. Plan and progress: [`odd/tasks/hype.md`](odd/tasks/hype.md).

## Architecture

```
Next.js (web) ──► API (Fastify + TypeScript)
                    ├─► PostgreSQL (users, podcasts, episodes, clips, likes/saves/follows, FTS indexes)
                    ├─► jobs table (Postgres queue, SKIP LOCKED)
                    │     └─► worker: download → ffmpeg 16 kHz chunks → Whisper API
                    │     └─► highlights job: LLM picks moments → ffmpeg cuts clips
                    └─► media storage (local disk behind a `Storage` interface; S3/R2 planned)
```

## Status

| Phase | Scope | Status |
|---|---|---|
| 1 | Auth, RSS import, episode listing | Done |
| 2 | Job queue + transcription | Done |
| 3 | AI highlights + ffmpeg clips | Done |
| 4 | Social feed + full-text search | Done |
| 5 | Polish: public clip pages (OG), rate limits, metrics, CI, Docker | Done |
| 6 | Case study | — |

## Running locally

Requirements: Node 22+, Docker.

```bash
npm install
docker compose up -d              # Postgres on :5433
npm run db:migrate -w @hype/api
npm run dev:api                   # http://localhost:4000
```

Configuration is read from environment variables. Each one has a default for local development:

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://hype:hype@localhost:5433/hype` | |
| `JWT_SECRET` | dev-only value | **Required** (32+ chars) when `NODE_ENV=production` |
| `WEB_ORIGIN` | `http://localhost:3000` | CORS origin allowed to send cookies |
| `PORT` | `4000` | |
| `GROQ_API_KEY` | — | **Easiest free setup.** Alone, it configures transcription (`whisper-large-v3-turbo`) and highlights (`openai/gpt-oss-120b`, open-weight) on Groq's free tier. Put it in `apps/api/.env.local` (git-ignored, loaded automatically) |
| `TRANSCRIBE_API_KEY` | — | Key for an OpenAI-compatible Whisper API. Without it, transcription jobs fail with a clear message |
| `TRANSCRIBE_BASE_URL` | `https://api.openai.com/v1` | Groq: `https://api.groq.com/openai/v1` |
| `TRANSCRIBE_MODEL` | `whisper-1` | Groq: `whisper-large-v3-turbo` |
| `LLM_API_KEY` | — | Key for an OpenAI-compatible chat API. Without it, highlight jobs fail at once with "Highlights are not configured: set LLM_API_KEY" (before downloading anything) |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | |
| `LLM_MODEL` | `gpt-4o-mini` | |
| `STORAGE_DRIVER` | `disk` | `disk` (STORAGE_DIR) or `postgres` (clips in the `media` table) |
| `STORAGE_DIR` | `<repo>/storage` | Where cut clips are stored (git-ignored) |
| `METRICS_TOKEN` | — | When set, `GET /metrics` requires `Authorization: Bearer <token>`; otherwise it is public |
| `COST_PER_AUDIO_MINUTE` | `0.006` | USD per transcribed minute, used for the cost estimate in `/metrics` |
| `TRUST_PROXY` | unset | Number of reverse-proxy hops in front of the API (usually `1`), so rate limits use the real client IP. Never set it when the API is reachable directly |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | — | Enable "Continue with Google" (both required; otherwise `/auth/google` is `404`). Setup: [docs/google-login.md](docs/google-login.md) |
| `YTDLP_PATH` | `yt-dlp` | Path of the `yt-dlp` executable used for YouTube links. The Docker image ships it at `/usr/local/bin/yt-dlp`. Locally on Windows: `winget install yt-dlp` (it also needs `ffmpeg`) |
| `PUBLIC_API_URL` | `http://localhost:4000` | Browser-visible API base used to build the Google `redirect_uri` (`<PUBLIC_API_URL>/auth/google/callback`); in production `https://<project>.vercel.app/api` |
| `PIPER_PATH` | `piper` | Piper TTS executable used for clip dubbing. The Docker image ships it at `/opt/piper/piper` |
| `PIPER_VOICES_DIR` | `<repo>/storage/piper-voices` | Folder with the voice models (`<voice>.onnx` + `<voice>.onnx.json`). Docker: `/opt/piper/voices` |
| `DUB_DUCK_ORIGINAL` | `true` | Keep the original clip audio at ~10% volume under the dubbed voice; `false` gives the synthetic voice alone |
| `METRICS_TOKEN` (production) | — | Without it, `/metrics` is disabled in production |

Web app variables: `NEXT_PUBLIC_API_URL` (public API address, inlined at build time; default `http://localhost:4000`), `API_URL` (server-side address used by Next.js to render `/c/[id]`; falls back to `NEXT_PUBLIC_API_URL`) and `SITE_URL` / `NEXT_PUBLIC_SITE_URL` (public URL of the web app, for Open Graph links; default `http://localhost:3000`).

Run the worker next to the API with `npm run worker`. For a quick preview without Docker, `npm run dev:api:memory` starts the API **and** the worker on an in-memory database (data is lost on restart).

## Supported links

Paste any of these on `/import` (or send them to `POST /import`):

| Link | What happens |
|---|---|
| RSS feed (`https://…/feed.xml`, any other http(s) URL) | Imports the feed, as `POST /podcasts` does |
| Spotify show `open.spotify.com/show/<id>` (also `/intl-xx/show/…` and `spotify:show:<id>`) | Reads the title from Spotify's public oEmbed (no key), finds the public RSS through the free iTunes Search API (best title match, normalised for case/accents/punctuation) and imports that feed |
| Spotify episode `open.spotify.com/episode/<id>` | Same, and the response includes `episodeId`, the episode of that feed with the most similar title; the web app opens the podcast with it highlighted |
| YouTube video `youtube.com/watch?v=`, `youtu.be/`, `youtube.com/shorts/`, `m.youtube.com` | **Experimental.** One synthetic podcast per channel (`youtube:channel:<id>`) and one episode per video (`guid youtube:<videoId>`), metadata from `yt-dlp`; transcription is queued at once |

Limitations:

- **Spotify exclusives** have no public RSS feed and cannot be imported (`422`). Matching is by title, so a very generic show name can occasionally pick the wrong feed.
- **YouTube is experimental.** Downloading is done with `yt-dlp` and may break the YouTube terms of service; use it only on content you may process. YouTube often blocks datacenter IPs ("Sign in to confirm you're not a bot", HTTP 429): the job then fails with "YouTube blocked the download from this server (experimental feature)". Only single videos are accepted (playlist parameters are ignored), audio is capped at 300 MB, a download times out after 15 minutes, and live streams are rejected.
- YouTube needs `yt-dlp` and `ffmpeg` on the machine running the worker (both are in the Docker image; `yt-dlp` is pinned in `apps/api/Dockerfile`). Locally on Windows: `winget install yt-dlp` (and `YTDLP_PATH` if it is not on `PATH`).

## Clip dubbing (EN ↔ ES)

Every clip of an English or Spanish episode can be dubbed into the other language (only free/open-source tools: your LLM for the translation, [Piper](https://github.com/rhasspy/piper) (MIT) for the voice, ffmpeg for the audio). The original clip is never modified.

- `POST /clips/:id/dub` `{language: "es"|"en"}` (session, write rate limit) queues the `dub:<clipId>:<lang>` job → `202 {job}`. `400` if the clip is already in that language, `422 {"error":"Dubbing supports English and Spanish clips only"}` if the transcript language is neither, `404` unknown clip. The source language comes from `transcripts.language`.
- `GET /clips/:id/dubs` → `[{language, status, progress, error, title, summary, captions, audioUrl}]` (job status plus the finished dub). `GET /clips/:id`, `/feed`, `/me/saved` and `/search` clips include `language` (source) and `dubs: [{language, audioUrl}]` for finished dubs.
- The job makes **one** LLM call translating title, summary and every caption segment (JSON validated with zod; wrong segment count → retried). Each segment is synthesized separately (voices `es_ES-davefx-medium`, `en_US-lessac-medium`), placed at its original start time, sped up with `atempo` (max 1.5×) when longer than its slot or padded with silence otherwise, and concatenated into one mono 96 kbps MP3. Captions carry the real resulting timings. Re-dubbing replaces the previous dub and deletes its media.
- Without Piper or the voice files the job fails with "Dubbing is not available on this server (Piper TTS missing)". Without an LLM key: "Dubbing is not configured: set LLM_API_KEY".
- Web: clip cards and `/c/<id>` have an "Original · Español/English" toggle; a finished dub plays with translated captions and an "AI-dubbed voice" label, otherwise logged-in users get a "Dub to Spanish/English" button that polls the job.

Limits: only English ↔ Spanish; Piper voices are synthetic and flat on names/acronyms; a very long translation is sped up at most 1.5× and the following segments are pushed later instead of overlapping, so a dub can end after the original clip. Synthesis runs one Piper process at a time (~200 MB peak) to fit 512 MB hosts such as Render free (not measured here). The Docker image bundles Piper `2023.11.14-2` and both voices (pinned and sha256-verified).

### Local setup (Windows)

1. Download [`piper_windows_amd64.zip`](https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip) (release 2023.11.14-2) and unzip it, e.g. to `C:\piper` (so `C:\piper\piper\piper.exe` exists).
2. Download the voices from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0) — the `.onnx` and the `.onnx.json` of `es/es_ES/davefx/medium/es_ES-davefx-medium` and `en/en_US/lessac/medium/en_US-lessac-medium` — into one folder, e.g. `C:\piper\voices`.
3. In `apps/api/.env.local`: `PIPER_PATH=C:\piper\piper\piper.exe` and `PIPER_VOICES_DIR=C:\piper\voices` (default folder: `storage/piper-voices`). You also need `ffmpeg` on `PATH` and an LLM key (`GROQ_API_KEY`).
4. On Linux/macOS use the matching release tarball and the same voice files.

## Tests

```bash
npm test
```

API tests run against [PGlite](https://pglite.dev), a real Postgres compiled to WASM that runs in-process. They need no Docker and every test gets a fresh database.

## API (phase 1)

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/auth/register` | — | `{email, password(min 8)}` → `201`, sets the `hype_session` httpOnly cookie. `409` if the email already exists |
| POST | `/auth/login` | — | `200`, or `401 {"error":"Invalid email or password"}` |
| POST | `/auth/logout` | — | `204`, clears the cookie |
| GET | `/auth/me` | ✓ | Current user (`id`, `email`, `name`, `avatarUrl`), or `401` |
| GET | `/auth/google` | — | `302` to Google (OAuth code + PKCE); `404 {"error":"Google login is not configured"}` when unset |
| GET | `/auth/google/callback` | — | Completes Google login, sets the session and redirects to the web app (`/login?error=google` on failure) |
| POST | `/import` | ✓ | `{url}` — paste an RSS, Spotify or YouTube link (see [Supported links](#supported-links)). Returns `{kind: "rss"\|"spotify"\|"youtube", podcast, episodeId?, experimental?}`; `201` new / `200` refreshed; `400` unsupported link; `422` unreadable link or Spotify exclusive. Same rate limit as `POST /podcasts` |
| POST | `/podcasts` | ✓ | `{feedUrl}` imports the feed (`201`) or refreshes it (`200`). `422 {"error":"Could not read RSS feed"}` |
| GET | `/podcasts` | — | Podcasts with `episodeCount` |
| GET | `/podcasts/:id` | — | Podcast, or `404 {"error":"Podcast not found"}` |
| GET | `/podcasts/:id/episodes?limit=20&offset=0` | — | Newest first, with `nextOffset` (`null` on the last page) |

| POST | `/episodes/:id/transcribe` | ✓ | Queues a transcription (`202`). Idempotent; a failed job is reset |
| GET | `/episodes/:id/transcript` | — | `{job: {status, progress, attempts, error}, transcript}`; status is `none`, `queued`, `running`, `done` or `failed` |

| GET | `/episodes/:id/clips` | — | `{job, clips}`: `job` has the same shape as the transcript job (the `highlights` job), `clips` are ordered by start time and include `captions` (rebased to clip time) and `audioUrl` |
| GET | `/clips/:id` | — | `{clip, episode, podcast}`, or `404 {"error":"Clip not found"}` |
| GET | `/media/:key` | — | Streams a stored clip (`audio/mpeg`, byte ranges supported). Only generated `<uuid>.mp3` names are served; any other key is `404` |

Episode lists include `transcriptStatus`. When a transcription finishes, a `highlights:<episodeId>` job is queued automatically.

### Social feed and search (phase 4)

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/feed?mode=latest\|following&cursor=&limit=20` | optional | Clips newest first (`limit` 1–50) with `podcast`, `episode`, `audioUrl`, `captions`, `likeCount` and `liked`/`saved` for the session user (`false` when anonymous). Returns `{clips, nextCursor}`; `nextCursor` is `null` on the last page. `mode=following` needs a session (`401`) and only shows followed podcasts. Bad `limit`/`mode`/`cursor` → `400 {"error":"Invalid input"}` |
| PUT / DELETE | `/clips/:id/like` | ✓ | Idempotent. `{liked, likeCount}`; `404 {"error":"Clip not found"}` |
| PUT / DELETE | `/clips/:id/save` | ✓ | Idempotent. `{saved, likeCount}`; `404 {"error":"Clip not found"}` |
| GET | `/me/saved?cursor=&limit=` | ✓ | Saved clips, most recently saved first, same shape as the feed |
| PUT / DELETE | `/podcasts/:id/follow` | ✓ | Idempotent. `{following, followerCount}`; `404 {"error":"Podcast not found"}` |
| GET | `/search?q=&limit=20` | optional | `q` 2–200 chars (else `400 {"error":"Invalid input"}`). `{clips, moments}`: clips are feed items; each moment is `{episodeId, episodeTitle, podcastId, podcastTitle, audioUrl, start, snippet}` where `start` is the transcript segment time in seconds and `snippet` wraps matches in `<mark>` |

`GET /podcasts` and `GET /podcasts/:id` now include `followerCount` and `following`. "Optional" auth means the session cookie is read when present; an absent or invalid cookie behaves as anonymous and never returns `401` on these public routes.

Web routes: `/` (feed, Latest / Following tabs, "Load more"), `/search`, `/saved`, `/podcasts`, `/import`.

### Phase 4 design decisions

- **Cursor, not offset, pagination.** The feed is append-heavy: with `OFFSET`, a clip inserted while the user scrolls shifts every page and produces duplicates, and deep offsets scan and discard rows. The cursor is an opaque base64url of `(created_at, id)` and the query is a keyset `WHERE (created_at, id) < (…) ORDER BY created_at DESC, id DESC` (backed by `clips_feed_idx`), so pages have no duplicates or gaps even when timestamps tie. The timestamp travels as Postgres text to keep microsecond precision (a JS `Date` would truncate to ms and skip rows). Saved clips use the same mechanism keyed on `saves.created_at`. The episode list from phase 1 keeps offset pagination (small, mostly static lists).
- **Full-text search in Postgres, no external engine.** `websearch_to_tsquery('simple', q)` accepts what users type (quoted phrases, `or`, `-word`) and never throws a syntax error. The `simple` configuration does no stemming or stop-word removal, so it works for transcripts in any language (at the cost of matching only exact word forms). Results are ranked with `ts_rank`; snippets come from `ts_headline`.
- **Transcript segments live in a side table.** Transcripts are stored as a JSON array, which cannot carry a GIN index; `jsonb_array_elements` at query time would scan every transcript. `transcript_segments(episode_id, idx, start_sec, end_sec, text, tsv)` has one row per segment with a generated `tsv` column and a GIN index, so a hit *is* the exact second to link to (`<audio>#t=start`). It is written in the same transaction as the transcript (`saveTranscript`) and backfilled by the `0004_search` migration. Clips get a generated `search` tsvector (title weight A, summary weight B) with its own GIN index. Known limitation: a phrase that spans two segments is not found as a phrase.
- **Likes, saves and follows are join tables** with composite primary keys `(user_id, clip_id | podcast_id)` and cascading foreign keys: `PUT` is an `INSERT … ON CONFLICT DO NOTHING`, `DELETE` a plain delete, so both are idempotent and counts are `count(*)` (no denormalised counters to drift).
- **Optimistic UI.** Like, save and follow buttons flip immediately and roll back (with an error message) if the request fails; the count returned by the API replaces the optimistic one on success.

### Design decisions

- **Postgres as the job queue.** Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so many workers can run safely. Each job has a natural key (`transcribe:<episodeId>`) so it is never queued twice. Failures are retried with exponential backoff (30 s, 60 s, …); permanent errors (HTTP 4xx, undecodable audio, bad API key) fail at once; jobs whose worker died are requeued. Chosen over Redis: one less service, and enqueueing is transactional with the data.
- **Chunked transcription.** ffmpeg re-encodes audio to 16 kHz mono 32 kbps and splits it into 10-minute chunks (≈ 2.4 MB each, under the 25 MB API limit). Segment timestamps are shifted back to episode time.

- **Highlights are validated, then snapped.** The LLM is asked for JSON (`response_format: json_object`) which is checked with zod; invalid JSON is a retryable error. LLMs guess timestamps, so `selectHighlights` snaps every start/end to the nearest transcript segment boundary (clips never begin or end mid-sentence and captions match the audio exactly), keeps clips of 20–75 s (longer ones are trimmed back to the last boundary that fits, shorter ones dropped so the feed has no throwaway clips), removes overlaps (higher score wins) and keeps the top 5. The prompt is capped at ~100k characters, so for extremely long episodes only the beginning is analysed.
- **Clips are cut once per run.** The episode is downloaded once and ffmpeg cuts each clip (mono, 96 kbps MP3, 0.25 s fades). Re-running highlights replaces the episode clips in one transaction and deletes the old media files. Re-transcribing an already highlighted episode does not re-run highlights (the job key is unique); that is intentional, to avoid paying twice for the LLM.
- **Media serving is path-safe.** Storage keys are generated UUID names, validated against a strict pattern before touching the disk, so `/media/../x` style keys are `404`.
- **Re-imports are idempotent.** Podcasts are unique by `feed_url` and episodes by `(podcast_id, guid)`, so importing again updates rows instead of duplicating them.
- **SSRF guard.** The feed fetcher only follows `http(s)`, rejects private and loopback addresses on every redirect hop, and enforces a 10 s timeout and a 25 MB size cap. Known limitation: DNS rebinding is not mitigated.
- **No user enumeration.** Login returns the same error for an unknown email or a wrong password, and compares against a dummy hash so response timing does not reveal which emails exist.

## Phase 5: polish

- **Public clip page** `/c/<clipId>` (server-rendered): title/description, Open Graph and Twitter tags, a generated `opengraph-image` (clip title, podcast, waveform), player with live captions, link to the full episode at the exact second, and a "Clip not found" page. Clip cards have a **Share** button (Web Share API, falling back to copying the link, with a "Link copied" confirmation). The API response is cached for a few minutes (`use cache`). Known limitation: because the page streams, an unknown id renders the not-found page with `noindex` but HTTP status 200.
- **Rate limiting** (`@fastify/rate-limit`, in memory, so per API instance): 600 req/min per client globally, 10/min per IP on `POST /auth/login` and `/auth/register`, 20/min per user (IP when anonymous) on `POST /podcasts` and `POST /episodes/:id/transcribe`. Over the limit: `429 {"error":"Too many requests"}` with `Retry-After`. Limits are options of `buildApp({ rateLimit: { global, auth, write, windowMs } })`. With several API instances, move the store to Redis.
- **Security headers**: `@fastify/helmet` on the API (CSP `default-src 'none'; frame-ancestors 'none'`, `Cross-Origin-Resource-Policy: cross-origin` so the web app can play media, `no-referrer`), and `headers()` in `next.config.ts` for the web (`nosniff`, referrer policy, `frame-ancestors 'none'`).

### Metrics

`GET /metrics` (JSON) — numbers for the case study:

```json
{
  "jobs": { "transcribe": { "queued": 0, "running": 0, "done": 12, "failed": 1 }, "highlights": { "queued": 0, "running": 0, "done": 11, "failed": 0 } },
  "transcripts": { "count": 12, "avgProcessingMs": 41250.5, "p95ProcessingMs": 88000, "audioMinutes": 640.25 },
  "clips": { "total": 55 },
  "cost": { "usdPerAudioMinute": 0.006, "estimatedTranscriptionUsd": 3.8415 }
}
```

Job counts are grouped by type and status; processing time is the transcription time stored per transcript; the cost is `audioMinutes × COST_PER_AUDIO_MINUTE` (transcription only, LLM cost is not included).

### CI

`.github/workflows/ci.yml` runs on every push and pull request (Node 22, `npm ci`): API tests (ffmpeg installed) and `tsc`; web `next build`, `tsc` and `eslint`.

## Deploy

Free-tier setup (primary): **web** on Vercel, **API + worker** on a Render free web service (one service, config in [`render.yaml`](render.yaml); clip audio is stored in Postgres with `STORAGE_DRIVER=postgres`, since Render free has no disk), **Postgres** on Neon, AI on Groq. The browser only talks to the Vercel domain: `/api/*` is a Vercel rewrite to the API (`API_PROXY_TARGET`), so the session cookie stays first-party. Click-by-click steps, Vercel wiring and a smoke-test checklist: **[docs/deploy-render.md](docs/deploy-render.md)** (expect a ~30–60 s cold start after 15 min idle).

Alternative: **Fly.io** (one app, one machine with a volume, config in [`fly.toml`](fly.toml), default `STORAGE_DRIVER=disk`): **[docs/deploy.md](docs/deploy.md)**.

Other hosts: the API image (`apps/api/Dockerfile`, build context: repository root) runs the API by default, the worker with `node --import tsx src/worker.ts`, both together with `src/start-all.ts`; run `node --import tsx src/db/migrate.ts` before each release. With the default `STORAGE_DRIVER=disk`, API and worker must share the same `STORAGE_DIR` volume; with `STORAGE_DRIVER=postgres` clips live in the `media` table and no volume is needed. Set `MIGRATE_ON_START=true` to run migrations when `start-all.ts` boots. The web can also be built from `apps/web/Dockerfile` (set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL` at build time).

Whole stack locally with Docker (Postgres, migrations, API, worker, web):

```bash
docker compose --profile app up --build   # web :3000, api :4000
```

Optional variables for compose: `JWT_SECRET`, `WEB_ORIGIN`, `METRICS_TOKEN`, `TRANSCRIBE_API_KEY`, `LLM_API_KEY`, `PUBLIC_API_URL`, `PUBLIC_SITE_URL`. Redis was removed from compose: the queue lives in Postgres. The Docker setup was validated with `docker compose config` only; the images have not been built here.
