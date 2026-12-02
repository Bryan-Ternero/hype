# Hype — AI podcast clips platform
Developer portfolio project inspired by the "Hype Audio" case study on cofolios.com.
Built phase by phase; each phase is a reviewable set of commits on its own branch.

## Specs
- S1 Product: "El usuario pega el RSS de un podcast (o sube un audio). El sistema transcribe el episodio y una IA detecta los momentos más interesantes. Se generan clips de 30–60 s con subtítulos. Los clips aparecen en un feed social: likes, guardar, seguir podcasts, compartir. Cada clip linkea al episodio completo en el minuto exacto."
- S2 Architecture: Next.js (web) → API (Node/TS) → PostgreSQL, Redis + queue, worker (download → Whisper → LLM → ffmpeg), S3/R2 storage.
- S3 Fase 1 — Base: "Auth, importar podcast por RSS, listar episodios" (modelado de datos + auth).
- S4 Fase 2 — Pipeline: "Cola de jobs: descargar → transcribir → guardar transcript con timestamps" (async, retries).
- S5 Fase 3 — IA highlights: "LLM propone clips; ffmpeg los corta" (structured output).
- S6 Fase 4 — Feed social: "Feed paginado, likes, follows, búsqueda full-text en transcripts".
- S7 Fase 5 — Pulido: "Página pública por clip (OG preview), tests, CI, métricas".
- S8 Fase 6 — Case study: "Página en tu portfolio con diagrama, decisiones y números".
- S9 Stack: user handles JS/TS and Python well. Local env: Node 24, ffmpeg, Docker (daemon not always running), no local Python (Python worker runs in Docker).

## Tasks
- T1 S3 — Monorepo scaffold, docker-compose (Postgres 5433, Redis), API with auth (register/login/logout/me), RSS import, podcasts/episodes endpoints, tests (PGlite) — inline — done (17 tests, typecheck, real-feed smoke with The Daily: 3054 episodes) — commit: pending (no git identity configured)
- T2 S3 — Web (Next.js): register/login, import RSS, podcast list, episode list — inline — build/lint/tsc OK, pages return 200; visual review by user pending — commit: pending
- T3 S4 — Phase 2: Postgres-backed job queue (SKIP LOCKED, retries with backoff, stale-lock recovery), transcribe job (SSRF-safe download → ffmpeg 16 kHz mono chunks → OpenAI-compatible Whisper API → transcript with timestamped segments), API endpoints, worker process, web transcribe button + transcript view — inline — done (30 tests incl. real ffmpeg split; real download of a The Daily episode through a 5+ hop redirect chain, 36 MB → 4 chunks in 7.7 s; API/web typecheck + lint OK). Not verified: a real Whisper call (no API key available) — commit: pending (no git identity)
- T4 S5 — Phase 3: `highlights` job auto-queued after transcription → OpenAI-compatible LLM returns JSON highlights (zod-validated) → snapped to segment boundaries, 20–75 s, no overlaps, top 5 → ffmpeg cuts MP3 clips with fades → clips table with caption segments; local media storage served by API; `/episodes/:id/clips`, `/clips/:id`; web clip cards with player, live captions and link to the full episode at the exact second — delegated (gentle-ai-worker, context backstop) — done: 51 tests (incl. real ffmpeg cut, media traversal), API/web typecheck + lint OK, re-run by parent. Not verified: real LLM call (no key), visual UI — commit: pending (no git identity)
- T5 S6 — Phase 4: public clip feed (cursor pagination, "latest" and "following"), likes, saves, follow podcasts, full-text search over transcripts and clips (Postgres tsvector + GIN, results link to the exact second), web feed/search/saved pages — delegated — done: 73 tests, API tsc, web tsc/lint/build OK (re-run by parent). Not verified visually — commit: pending (no git identity)
- T6 S7 — Phase 5: public clip page /c/[id] with server-rendered metadata + OG image, share button, rate limiting on auth/import/transcribe, structured metrics endpoint (jobs by status, avg processing time, cost estimate), GitHub Actions CI (api tests+tsc, web tsc+lint+build), Dockerfiles for api/worker/web + compose profile, deploy notes — delegated — done: 83 tests, API tsc, web build/tsc/lint OK (re-run by parent), `docker compose config` OK. Not verified: Docker image builds, existing-clip page/OG in browser, CI run on GitHub — commit: pending
- T7 S8 — Phase 6: docs/case-study.md template (problem, architecture, decisions, security, results table with TBD to fill from /metrics, next steps) — inline — done (draft; real numbers pending a keyed run) — commit: pending

## Log
- L1 (user request): "1. me manejo bien con js/ts y python, 2. vamos a comenzar con el proyecto completo fase por pase." — after choosing the Hype Audio project ranked #1 with the 6-phase plan above.
- L2 (user): project location "crea la carpeta del proyecto aca: D:\Desktop\Proyectos".
- L3 (decision): API in TypeScript (Fastify + Drizzle + zod), worker in Python (Whisper/ffmpeg) from phase 2; tests use PGlite (in-process Postgres) so they run without Docker; docker-compose Postgres on port 5433 because a local PostgreSQL 18 already uses 5432.
- L4 (user): "avisame cuando ya tengas una base lista para visualizar."
- L6 (user): "continua trabajando y pensando como llevar a una version 100% del proyecto."
- L7 (decision): queue lives in Postgres (`jobs` table + `FOR UPDATE SKIP LOCKED`) instead of Redis: one less service, transactional enqueue, testable on PGlite. Worker in TypeScript; transcription via any OpenAI-compatible Whisper endpoint (OpenAI or Groq) behind a `Transcriber` interface, because no local Python/Docker is available. A Python faster-whisper worker can plug in later through the same jobs table.
- L8 (user): "termina la T3 y detente."
- L9 (user): "continua." (no git identity or API keys provided yet)
- L10 (decision): media stored on local disk (`storage/`) behind a `Storage` interface so S3/R2 can be added in phase 5; LLM via any OpenAI-compatible chat endpoint (`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`).
- L11 (user): "tu sigue papa, despues me encaargo de todo." (continue; user will handle git identity and API keys later)
- L5 (decision): added `npm run dev:api:memory` (PGlite in-memory API) so the app can be previewed without Docker.
