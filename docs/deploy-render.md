# Deploy on Render (free, no card)

API + worker run as **one** Render free web service (`hype-api`, blueprint: [`render.yaml`](../render.yaml)).
Web stays on Vercel, Postgres on Neon, AI on Groq.

```
browser ──► https://hype-three-dun.vercel.app ──/api/*──► https://hype-api.onrender.com/*
```

Render free limits that shaped this setup:

- **No persistent disk** → clip audio is stored in Postgres (`media` table, `STORAGE_DRIVER=postgres`). Neon free (0.5 GB) holds roughly 1000 clips of ~360 KB.
- **No pre-deploy command** → migrations run when the container starts (`MIGRATE_ON_START=true`, idempotent).
- **512 MB RAM**, sleeps after ~15 min without traffic. Cold start: the **first request after sleep takes ~30–60 s**. While asleep the queue worker does not run either; queued jobs resume when the service wakes.

## 1. Create the service from the Blueprint

1. Push `render.yaml` to GitHub (`Bryan-Ternero/hype`, branch `main`).
2. Go to <https://dashboard.render.com> and sign in (GitHub login works, no card needed for free services).
3. Click **New +** (top right) → **Blueprint**.
4. **Connect a repository**: authorize GitHub if asked, then pick **Bryan-Ternero/hype** → **Connect**.
5. Blueprint name: anything (e.g. `hype`); branch `main`. Render reads `render.yaml` and lists the service `hype-api` (Free).
6. Fill the secret values it asks for (the ones marked `sync: false`):

| Variable | Where to get it |
| --- | --- |
| `DATABASE_URL` | Neon console → your project → **Connect** button → enable **Connection pooling** (pooled host, `-pooler` in the name) → copy the connection string (it ends with `?sslmode=require`) |
| `JWT_SECRET` | Any 64 random characters. Generate with `openssl rand -hex 32`, or on PowerShell: `-join ((48..57)+(97..102) \| Get-Random -Count 64 \| % {[char]$_})` |
| `GROQ_API_KEY` | <https://console.groq.com/keys> → **Create API Key** |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client (see README, Google login). Leave empty to disable "Continue with Google". Redirect URI to register: `https://hype-three-dun.vercel.app/api/auth/google/callback` |

7. Click **Deploy Blueprint**. The first build takes several minutes (Docker image with ffmpeg and yt-dlp).
8. Open the service → copy its URL (shown under the name, e.g. `https://hype-api.onrender.com`; if the name was taken Render adds a suffix, use the real URL).
9. Check it: `curl https://hype-api.onrender.com/` → `{"name":"Hype API","app":"https://hype-three-dun.vercel.app","health":"/health"}` and `/health` → `{"ok":true}`. In **Logs** you should see `migrations applied`, the server listening and `worker started`.

To change a secret later: service → **Environment** → edit → **Save, rebuild, and deploy**.

## 2. Point Vercel to Render

Replace the URL below with your real Render URL. Values must **not** contain a trailing newline (a newline in
`API_PROXY_TARGET` breaks the rewrite), so pipe them with `printf`, never `echo`.

```bash
cd apps/web
vercel env rm API_URL production --yes
vercel env rm API_PROXY_TARGET production --yes
printf 'https://hype-api.onrender.com' | vercel env add API_URL production
printf 'https://hype-api.onrender.com' | vercel env add API_PROXY_TARGET production
vercel deploy --prod
```

`API_PROXY_TARGET` is read at **build time**, so the redeploy is required.

## 3. Smoke test

- [ ] `curl https://hype-api.onrender.com/` → `{"name":"Hype API",...}`
- [ ] `curl https://hype-api.onrender.com/health` → `{"ok":true}`
- [ ] `curl https://hype-three-dun.vercel.app/api/health` → `{"ok":true}` (rewrite works)
- [ ] Sign up / log in on the Vercel site; reload, still logged in
- [ ] Add a podcast, request a transcript, watch it reach `done`
- [ ] Generate clips, play one (`/api/media/<key>` returns 200 `audio/mpeg`; `Range: bytes=0-10` returns 206)
- [ ] Render **Logs** show `migrations applied` and `worker started`
- [ ] Redeploy keeps clips (they are in Postgres, not on the container disk)

## Notes

- Render free web services spin down after ~15 min idle; keep this in mind for the first demo request. An external uptime pinger would keep it awake but also consumes the monthly free instance hours (750 h ≈ one always-on service).
- Large imports on 512 MB can run out of memory; if the service restarts mid-job, the queue retries it.
- Free-tier terms change; check Render's current pricing page.
- Nothing here was deployed from this repository's tooling; the commands are untested against live accounts.

## Keeping Fly.io as an alternative

Nothing changed for Fly: [`fly.toml`](../fly.toml) uses the default `STORAGE_DRIVER=disk` with the `/data` volume, and
`docs/deploy.md` still applies. To switch back, follow `docs/deploy.md` §2 and point Vercel's `API_URL` /
`API_PROXY_TARGET` at `https://hype-api.fly.dev` (same `printf` + `vercel deploy --prod` procedure). Clips saved in Postgres
by Render are not served by the disk driver (and vice versa), so regenerate clips after switching.
