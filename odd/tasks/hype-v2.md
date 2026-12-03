# Hype v2 — production check, translation/dubbing, YouTube/Spotify links, Google login
Follow-up to odd/tasks/hype.md (v1 is deployed: web on Vercel, API+worker on Fly.io `hype-api`, Postgres on Neon).
Constraint from the user: only free or open-source tools.

## Specs
- S1 Production check: "revisa si esta funcionando correctamente, y si la base de datos de registros funciona correctamente" — verify the deployed app end to end: register/login against Neon, import, transcribe, clips, feed.
- S2 Translation: "agregues una nueva opcion para traducir los clips cortos de ingles a español y viseversa". User chose **dubbing with a synthetic voice**: for a clip, produce a version in the other language (EN→ES, ES→EN) with translated captions, title and summary (Groq LLM) **and** a new dubbed audio generated with an open-source TTS (Piper). The original clip stays unchanged.
- S3 Links: "que se puedan sacar clips de videos o podcast de youtube o spotify pegando solo el enlace". User chose: **Spotify via public RSS** (resolve the Spotify show/episode to the same podcast's public RSS feed, e.g. through the free iTunes Search API; Spotify-exclusive shows without RSS get a clear error) **+ YouTube with yt-dlp, marked "experimental"** (user accepted the ToS and datacenter-blocking risk).
- S4 Google login: "deben poder ingresar con su correo de google login by google." — "Continue with Google" (OAuth 2.0 / OpenID Connect, free Google Cloud OAuth client). Same email as an existing password account must log into that account.

## Tasks
- T1 S1 — Deploy API to Fly, smoke test production (register/login on Neon, import, transcribe, clips, feed), fix issues — inline — BLOCKED: first `fly deploy` release failed ("JWT_SECRET must be set"): user has not run scripts/fly-setup.ps1 yet — commit: pending
- T2 S4 — Google login (API OAuth flow + web button + docs; user creates the OAuth client) — delegated — done: 133 tests, tsc/lint/build OK (parent re-run); real Google calls unverified until the user creates the OAuth client — commit: ed3a168
- T3 S3 — Paste a YouTube or Spotify link: resolver + yt-dlp source + web input — delegated — done: 187 tests, API/web checks OK (parent re-ran tests + tsc); unverified: real oEmbed/iTunes/yt-dlp calls, Docker build with yt-dlp (daemon down); no RED observed (worker wrote tests after code) — commit: see git log "feat(import)"
- T4 S2 — Clip dubbing EN↔ES: translation + Piper TTS + job + API + web toggle — delegated — commit: pending

## Log
- L1 (user): "se supone que ya estaria,ahora revisa si esta funcionando correctamente, y si la base de datos de registros funciona correctamente, ademas necesito que agregues una nueva opcion para traducir los clips cortos de ingles a español y viseversa,ademas de que se ´puedan sacar clips de videos o podcast de youtube o spotify pegando solo el enlace,ademas de que deben poder ingresar con su correo de google login by google."
- L2 (user decisions): translation = "Doblaje con voz sintética"; links = "Spotify vía RSS + YouTube con yt-dlp".
