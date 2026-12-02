# Case study — Hype: the best moments of every podcast

> Template for the portfolio page. Every `TBD` is a real number to fill in after running the
> full pipeline with API keys. Read the numbers from `GET /metrics`; never invent them.

## 1. Problem

Podcasts are long, and discovering new ones is slow: to decide if a show is worth it, you have to listen for 20 minutes.
Short clips fixed this for video (Shorts, Reels), but podcast clips are still cut by hand.

**Goal:** paste an RSS feed and get, automatically, the best 30–60 s moments of each episode, with captions, in a social feed. Each clip links back to the exact second of the full episode.

## 2. Solution (demo)

- Live demo: `TBD URL` · Repository: `TBD URL` · 60 s video: `TBD`
- Flow: import RSS → transcribe → AI picks highlights → clips with captions → feed, likes, follows, search.

## 3. Architecture

```
Next.js (Vercel) ──► Fastify API ──► PostgreSQL
                         │              ├─ jobs (queue, SKIP LOCKED)
                         │              ├─ transcripts + transcript_segments (tsvector, GIN)
                         │              └─ clips, likes, saves, follows
                         └─ worker: download (SSRF-guarded) → ffmpeg 16 kHz chunks
                                    → Whisper API → LLM highlights → ffmpeg clips → storage
```

## 4. Key decisions and trade-offs

| Decision | Alternative | Why |
|---|---|---|
| **Queue in Postgres** (`FOR UPDATE SKIP LOCKED`) | Redis + BullMQ | One less service, enqueueing is transactional with the data, and it is testable in-process. Limit: throughput of thousands of jobs per second, far above this use case. |
| **Natural job keys** (`transcribe:<episodeId>`) | Random IDs | Idempotency for free: double clicks or retries never transcribe twice (and never pay twice). |
| **Audio in 10-minute chunks** at 16 kHz mono 32 kbps | Send the whole file | Hosted Whisper APIs cap uploads at 25 MB; a 10-minute chunk is about 2.4 MB. Timestamps are shifted back to episode time. |
| **LLM proposes, code decides** | Trust the LLM output | `selectHighlights` snaps to sentence boundaries, enforces 20–75 s, removes overlaps and keeps the top 5. The model's JSON is validated with zod; invalid output is retried. |
| **Full-text search per segment** | Search the whole transcript | One row per segment lets a hit land on the exact second. Limit: phrases spanning two segments do not match. |
| **Keyset cursors** | Offset pagination | Stable pages while new clips arrive; no duplicates and no gaps. |
| **Tests on PGlite** | Mocks or Docker | Real Postgres in-process: 83 tests run without Docker, with a fresh database per test. |

## 5. Security

- **SSRF guard:** feed and audio downloads only use http(s) and reject private or loopback IPs on every redirect hop. They have size caps and timeouts.
- **Sessions:** httpOnly SameSite cookie. Login responses are the same, in content and timing, for an unknown email and a wrong password.
- **Hardening:** per-IP rate limits on login and register, and per-user limits on expensive writes. Helmet headers.
- **Media:** generated keys only, so path traversal is impossible.

## 6. Results (fill from `/metrics`)

| Metric | Value |
|---|---|
| Episodes transcribed | 1 (first real run, NPR News Now) |
| Audio minutes processed | 5.08 |
| Transcription time per episode | 5.2 s for 5 min of audio (Groq whisper-large-v3-turbo) |
| Speed vs real time | ~59× faster than real time; highlights + 4 clips cut in 9 s more |
| Cost | $0 on Groq free tier (paid OpenAI Whisper would be ≈ $0.36 per audio hour) |
| Clips per episode | 4 (30–47 s, scores 8–9) |
| Lighthouse (feed page) | TBD |

## 7. What I would do next

- A Python faster-whisper worker on a GPU, through the same `jobs` table, to cut costs.
- Audiogram video clips (waveform plus burned-in captions) for TikTok and Reels.
- Semantic search with embeddings (pgvector) next to full-text search.
- Shared rate limiting (Redis or Postgres) when running more than one API instance.
