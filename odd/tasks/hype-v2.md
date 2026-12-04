# Hype v2 — production check, translation/dubbing, YouTube/Spotify links, Google login
Follow-up to odd/tasks/hype.md (v1 is deployed: web on Vercel, API+worker on Fly.io `hype-api`, Postgres on Neon).
Constraint from the user: only free or open-source tools.

## Specs
- S1 Production check: "revisa si esta funcionando correctamente, y si la base de datos de registros funciona correctamente" — verify the deployed app end to end: register/login against Neon, import, transcribe, clips, feed.
- S2 Translation: "agregues una nueva opcion para traducir los clips cortos de ingles a español y viseversa". User chose **dubbing with a synthetic voice**: for a clip, produce a version in the other language (EN→ES, ES→EN) with translated captions, title and summary (Groq LLM) **and** a new dubbed audio generated with an open-source TTS (Piper). The original clip stays unchanged.
- S3 Links: "que se puedan sacar clips de videos o podcast de youtube o spotify pegando solo el enlace". User chose: **Spotify via public RSS** (resolve the Spotify show/episode to the same podcast's public RSS feed, e.g. through the free iTunes Search API; Spotify-exclusive shows without RSS get a clear error) **+ YouTube with yt-dlp, marked "experimental"** (user accepted the ToS and datacenter-blocking risk).
- S4 Google login: "deben poder ingresar con su correo de google login by google." — "Continue with Google" (OAuth 2.0 / OpenID Connect, free Google Cloud OAuth client). Same email as an existing password account must log into that account.

## Tasks
- T1 S1 — Deploy API to Fly, smoke test production (register/login on Neon, import, transcribe, clips, feed), fix issues — inline — done: production smoke via https://hype-three-dun.vercel.app/api → register 201, login 200, me 200, bad login 401, import 201, transcribe 202, highlights done (5 clips), feed 5, media 200 audio/mpeg. Fixed trailing-newline env breaking the Vercel rewrite. Open: Fly trial stops the machine after 5 min until the user adds a card — commit: 3509d52
- T2 S4 — Google login (API OAuth flow + web button + docs; user creates the OAuth client) — delegated — done: 133 tests, tsc/lint/build OK (parent re-run); real Google calls unverified until the user creates the OAuth client — commit: ed3a168
- T3 S3 — Paste a YouTube or Spotify link: resolver + yt-dlp source + web input — delegated — done: 187 tests, API/web checks OK (parent re-ran tests + tsc); unverified: real oEmbed/iTunes/yt-dlp calls, Docker build with yt-dlp (daemon down); no RED observed (worker wrote tests after code) — commit: see git log "feat(import)"
- T5 S1 — Move API+worker from Fly (trial stops after 5 min) to Render free web service: Postgres-backed media storage (no disk on Render free, no extra account), render.yaml blueprint, friendly GET / on the API, runbook; then point Vercel to Render — delegated — commit: pending
- T4 S2 — Clip dubbing EN↔ES: translation + Piper TTS + job + API + web toggle — delegated — commit: pending

## Log
- L1 (user): "se supone que ya estaria,ahora revisa si esta funcionando correctamente, y si la base de datos de registros funciona correctamente, ademas necesito que agregues una nueva opcion para traducir los clips cortos de ingles a español y viseversa,ademas de que se ´puedan sacar clips de videos o podcast de youtube o spotify pegando solo el enlace,ademas de que deben poder ingresar con su correo de google login by google."
- L3 (user): "vamos con la b, y continua." (B = move the API to Render, free, no card; ~30 s cold start)
- L4 (decision): store clip media in Postgres (bytea table behind the existing `Storage` interface) instead of Cloudflare R2: no new account or card, Neon free 0.5 GB fits ~1000 clips of ~360 KB; R2 stays a possible later driver.
- L2 (user decisions): translation = "Doblaje con voz sintética"; links = "Spotify vía RSS + YouTube con yt-dlp".
