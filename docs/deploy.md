# Deploy runbook (free tier) — Fly.io alternative

> The primary free path is now **Render**: see [deploy-render.md](deploy-render.md). This page documents Fly.io (disk storage, `fly.toml`), which keeps working.

Web on **Vercel**, API + worker on **Fly.io** (one app, one machine), Postgres on **Neon**, AI on **Groq**.

```
browser ──► https://<project>.vercel.app ──/api/*──► https://hype-api.fly.dev/*
```

The browser only talks to the Vercel domain. `/api/:path*` is a Vercel rewrite to Fly, so the session
cookie (`hype_session`: `Path=/`, `HttpOnly`, `SameSite=Lax`, `Secure`, no `Domain`) is set for the Vercel
domain and CORS is never exercised. Clip audio (`/media/<key>`) is requested as `/api/media/<key>`.
Server-side rendering calls Fly directly through `API_URL`.

Why one machine: the worker cuts clips to disk and the API serves them; Fly volumes attach to a single
machine, so both run in the same container (`apps/api/src/start-all.ts`, exits if either process dies and
Fly restarts the machine). To scale out, implement the `Storage` interface for S3/R2 first.

## 1. Neon and Groq

- Neon: create a project, copy the connection string (with `sslmode=require`) → `DATABASE_URL`.
- Groq: create an API key at console.groq.com → `GROQ_API_KEY` (configures transcription and highlights).

## 2. Fly.io (API + worker)

Run from the repository root. Pick `gru` (São Paulo) or `scl` (Santiago); keep `primary_region` in `fly.toml` equal to the volume region.

```bash
fly auth login
fly apps create hype-api                       # or: fly launch --no-deploy --copy-config
fly volumes create hype_storage --region gru --size 1
fly secrets set \
  DATABASE_URL="..." \
  JWT_SECRET="$(openssl rand -hex 32)" \
  GROQ_API_KEY="..." \
  METRICS_TOKEN="$(openssl rand -hex 16)" \
  WEB_ORIGIN="https://<project>.vercel.app"
fly deploy
```

Secrets: `DATABASE_URL`, `JWT_SECRET` (32+ chars), `GROQ_API_KEY`, `METRICS_TOKEN`, `WEB_ORIGIN` (the Vercel URL; with the proxy the
requests are same-origin, so this only matters for direct API access). Non-secret env lives in `fly.toml`
(`NODE_ENV`, `PORT=4000`, `TRUST_PROXY=1`, `STORAGE_DIR=/data`). `fly deploy` runs the migrations first (`release_command`).

If `WEB_ORIGIN` is unknown until Vercel is deployed, set it afterwards: `fly secrets set WEB_ORIGIN=...`.

## 3. Vercel (web)

Project settings (dashboard → Settings → General):

| Setting | Value |
| --- | --- |
| Root Directory | `apps/web` |
| Include source files outside of the Root Directory | enabled (needed for the root `package-lock.json` / workspaces) |
| Framework Preset | Next.js |
| Install Command | default (`npm install` detects the workspace root) |
| Build Command | default (`next build`) |
| Node.js version | 22.x |

No `vercel.json` is needed: the rewrite lives in `apps/web/next.config.ts` and is driven by `API_PROXY_TARGET`
(read **at build time**, so set it before `vercel --prod`).

```bash
cd apps/web
vercel link
vercel env add API_URL production              # https://hype-api.fly.dev
vercel env add API_PROXY_TARGET production     # https://hype-api.fly.dev
vercel env add PUBLIC_SITE_URL production      # https://<project>.vercel.app (or custom domain)
vercel --prod
```

Do **not** set `NEXT_PUBLIC_API_URL` on Vercel: unset, the client uses `/api`. If the site URL changes, update
`PUBLIC_SITE_URL` and `fly secrets set WEB_ORIGIN=...`, then redeploy.

## 4. Smoke test

- [ ] `curl https://hype-api.fly.dev/health` → `{"ok":true}`
- [ ] `curl https://<project>.vercel.app/api/health` → `{"ok":true}` (rewrite works)
- [ ] `fly status` shows one machine `started`, health check `passing`; `fly logs` shows `worker started` and the server listening
- [ ] Sign up / log in on the Vercel site; DevTools shows `hype_session` on the Vercel domain (Secure, HttpOnly) and no request to `fly.dev`
- [ ] Reload: still logged in
- [ ] Add a podcast, request a transcript, watch it reach `done` (worker + Groq + Neon)
- [ ] Generate clips; play one (`/api/media/...` returns 200 audio) and open its public page `/c/<id>` (SSR via `API_URL`)
- [ ] `curl -H "Authorization: Bearer $METRICS_TOKEN" https://hype-api.fly.dev/metrics` returns metrics (without the token: 401/404)
- [ ] `fly deploy` again keeps clips (volume at `/data`)

## Notes

- Free-tier limits change; check current Fly (machine/volume billing) and Vercel Hobby (non-commercial) terms.
- The machine stays on (`auto_stop_machines = "off"`, `min_machines_running = 1`) so the queue keeps processing.
- Nothing here was deployed from this repository's tooling; the commands are untested against live accounts.
