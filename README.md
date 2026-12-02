# Hype — AI podcast clips

Paste a podcast RSS feed. Hype transcribes the episodes, an LLM picks the best moments, and they are cut into 30–60 s clips with subtitles. The clips go into a social feed, and each one links back to the exact minute of the full episode.

> Portfolio project, built phase by phase. Plan and progress: [`odd/tasks/hype.md`](odd/tasks/hype.md).

## Architecture

```
Next.js (web) ──► API (Fastify + TypeScript)
                    ├─► PostgreSQL (users, podcasts, episodes, clips)
                    ├─► Redis + queue           (phase 2)
                    │     └─► Python worker: download → Whisper → LLM → ffmpeg
                    └─► S3/R2 storage           (phase 3)
```

## Status

| Phase | Scope | Status |
|---|---|---|
| 1 | Auth, RSS import, episode listing | API done; web in progress |
| 2 | Job queue + transcription | — |
| 3 | AI highlights + ffmpeg clips | — |
| 4 | Social feed + full-text search | — |
| 5 | Polish: OG pages, CI, metrics | — |
| 6 | Case study | — |

## Running locally

Requirements: Node 22+, Docker.

```bash
npm install
docker compose up -d              # Postgres on :5433, Redis on :6379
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
| GET | `/auth/me` | ✓ | Current user, or `401` |
| POST | `/podcasts` | ✓ | `{feedUrl}` imports the feed (`201`) or refreshes it (`200`). `422 {"error":"Could not read RSS feed"}` |
| GET | `/podcasts` | — | Podcasts with `episodeCount` |
| GET | `/podcasts/:id` | — | Podcast, or `404 {"error":"Podcast not found"}` |
| GET | `/podcasts/:id/episodes?limit=20&offset=0` | — | Newest first, with `nextOffset` (`null` on the last page) |

### Design decisions

- **Re-imports are idempotent.** Podcasts are unique by `feed_url` and episodes by `(podcast_id, guid)`, so importing again updates rows instead of duplicating them.
- **SSRF guard.** The feed fetcher only follows `http(s)`, rejects private and loopback addresses on every redirect hop, and enforces a 10 s timeout and a 25 MB size cap. Known limitation: DNS rebinding is not mitigated.
- **No user enumeration.** Login returns the same error for an unknown email or a wrong password, and compares against a dummy hash so response timing does not reveal which emails exist.
