# Hype v3 — remove Google login, fix audio and imports, admin panel, improvements
Follow-up to odd/tasks/hype-v2.md. Production: web https://hype-three-dun.vercel.app (Vercel, proxies /api/* to the API), API+worker https://hype-api-nyp9.onrender.com (Render free, Docker, sleeps when idle), Postgres on Neon, AI on Groq. Constraint: only free or open-source tools.

## Specs
- S1 Remove Google login: "quitemos la verificacion con google" — remove the Google sign-in feature (routes, config, web button, docs, fly-setup/render.yaml entries, tests); email + password stays.
- S2 Audio: "hay fallos en algunas pistas de audio" — find which audio playback fails (clip MP3s, dubbed audio, episode audio links, through the Vercel proxy / Render cold starts / range requests / CORS / content types) and fix it.
- S3 Spotify links: "cuando coloco un url de openspotify tarda en cargar para denegar la accion" — imports must answer fast (short timeouts, fail fast with a clear message) and Spotify shows must work in production on Render (where Spotify may serve datacenter IPs a different page); fallback: search the show by name in the free Apple Podcasts directory.
- S4 Improvements: "mejoremos lo demas … etc, busca mas oportunidades de mejora" — audit and implement the most valuable improvements (UX, reliability, security, performance).
- S5 Admin panel: "un panel admin para poder ver la informacion del sistema, logs, tiempos, errores, etc." — admin-only web page showing system info, recent logs, timings (requests and jobs), errors, jobs and their failures, usage counts.

## Tasks
- T1 S2,S3,S4 — Read-only audit: reproduce audio failures and Spotify slowness against production, list improvement opportunities with evidence — explore — commit: n/a
- T2 S1 — Remove Google login — worker — commit: pending
- T3 S3 — Fast-failing imports + Spotify on Render (embed/page fallbacks + Apple Podcasts name search) — worker — commit: pending
- T4 S2 — Audio fixes from the audit — worker — commit: pending
- T5 S5 — Admin panel (admin role, persisted request/error/job logs, metrics, web /admin) — worker — commit: pending
- T6 S4 — Top improvements from the audit — worker — commit: pending

## Log
- L1 (user): "quitemos la verificacion con google, y mejoremos lo demas, hay fallos en algunas pistas de audio, cuando coloco un url de openspotify tarda en cargar para denegar la accion, etc, busca mas oportunidades de mejora y un panel admin para poder ver la informacion del sismtem,logs,tiempos, errores, etc."
- L2 (decision): admins are configured with `ADMIN_EMAILS` (comma-separated, non-secret env var in Render); default suggestion for the owner: the email he uses for Fly/Neon (bryanter79@gmail.com), confirmed with the user before relying on it. Logs live in Postgres (Render free logs are not accessible to the app), with retention limits to respect the Neon free tier.
- L3 (audit T1, read-only, code + prod GET probes): S2-1 Render cold start serves its HTML placeholder for /api/media and /api/feed → <audio> fails silently, api() swallows non-JSON (clip-player.tsx:11-18, lib/api.ts:20-21); S2-2 YouTube episodes render <audio src=youtube watch page> (import.ts:92, episode-transcript.tsx:82); S2-3 clips cut before the Postgres storage switch have audio_key without a media row → 404 (to verify); S2-4 silent .catch(() => {}) in episode-clips.tsx:21, episode-transcript.tsx:32, clip-dub.tsx:86; S2-6 http: enclosures blocked as mixed content. S3-1 Spotify worst case ~50 s (10 s per hop, sequential, 3 candidate feeds, no overall deadline: resolve.ts:60-65,137-154,199-227); S3-2 'exclusive' in prod = no iTunes match ≥ 0.6 or generic page title (resolve.ts:97-105,213-231), failures not logged; S3-3 oEmbed gives the latest episode title, not the show; S3-4 no spotify_id→feed cache. S4 top: keep-alive ping + cold-start UI; per-user daily Groq quotas (only 20/min rate today); re-import overwrites shared podcasts (import-feed.ts:14-33) → freshness check/skip unchanged; feed query correlated subqueries + captions in every item (feed.ts); bytea media vs Neon free storage cap; request ids in error bodies.
