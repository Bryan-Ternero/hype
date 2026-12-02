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
- T1 S3 — Monorepo scaffold, docker-compose (Postgres 5433, Redis), API with auth (register/login/logout/me), RSS import, podcasts/episodes endpoints, tests (PGlite) — inline — commit: pending
- T2 S3 — Web (Next.js): register/login, import RSS, podcast list, episode list — inline — commit: pending
- T3 S4 — Phase 2 — pending
- T4 S5 — Phase 3 — pending
- T5 S6 — Phase 4 — pending
- T6 S7 — Phase 5 — pending
- T7 S8 — Phase 6 — pending

## Log
- L1 (user request): "1. me manejo bien con js/ts y python, 2. vamos a comenzar con el proyecto completo fase por pase." — after choosing the Hype Audio project ranked #1 with the 6-phase plan above.
- L2 (user): project location "crea la carpeta del proyecto aca: D:\Desktop\Proyectos".
- L3 (decision): API in TypeScript (Fastify + Drizzle + zod), worker in Python (Whisper/ffmpeg) from phase 2; tests use PGlite (in-process Postgres) so they run without Docker; docker-compose Postgres on port 5433 because a local PostgreSQL 18 already uses 5432.
