# Google login ("Continue with Google")

OAuth 2.0 authorization code flow with PKCE (S256) and OpenID Connect. The API does the whole flow; the web only links to `GET /auth/google`. Free: a Google Cloud OAuth client costs nothing and needs no billing account.

If `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are not set, `/auth/google` answers `404 {"error":"Google login is not configured"}` and everything else works as before.

## 1. Create the OAuth client (Google Cloud Console)

1. Open <https://console.cloud.google.com/> and create a project (e.g. `hype`).
2. **APIs & Services → OAuth consent screen** (may appear as *Google Auth Platform → Branding/Audience*):
   - User type: **External**. App name `Hype`, support email and developer email: yours.
   - Scopes: `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile` (the default non-sensitive ones).
   - Publishing status: leave it in **Testing** and add every Google account that must be able to log in under **Test users** (up to 100). To let anyone log in, click **Publish app** later; these scopes need no Google verification.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized redirect URIs** (exact, no trailing slash):
     - `https://hype-three-dun.vercel.app/api/auth/google/callback`
     - `http://localhost:4000/auth/google/callback`
   - Authorized JavaScript origins: not needed (no browser-side Google script is used).
4. Copy the **Client ID** and **Client secret**.

Why the production URI contains `/api`: the browser only talks to the Vercel domain and `/api/*` is rewritten to Fly, so the callback arrives as `https://hype-three-dun.vercel.app/api/auth/google/callback`. The API builds that `redirect_uri` from `PUBLIC_API_URL` (already set in `fly.toml`); it must match the console entry exactly.

## 2. Store the credentials

Locally, in `apps/api/.env.local` (git-ignored, never commit it):

```
GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
```

`PUBLIC_API_URL` defaults to `http://localhost:4000`, which matches the second redirect URI. Restart `npm run dev:api`.

In Fly, from the repository root in PowerShell (the script also stores `DATABASE_URL`, `JWT_SECRET` and `GROQ_API_KEY`; it adds the Google values only if both are present in `apps/api/.env.local`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fly-setup.ps1
fly deploy
```

`fly deploy` is needed so the new `PUBLIC_API_URL` and the migration `0005_google_auth` (nullable `password_hash`, `google_sub`, `name`, `avatar_url`) are applied.

## 3. Behaviour

- `GET /auth/google` → `302` to Google with `client_id`, `redirect_uri`, `scope=openid email profile`, `state`, `nonce` and `code_challenge` (S256). `state`, PKCE verifier and nonce live in the signed httpOnly `hype_google` cookie (10 min, `SameSite=Lax`).
- `GET /auth/google/callback` checks the state cookie, exchanges the code at `https://oauth2.googleapis.com/token`, verifies the ID token with `jose` (Google JWKS signature, `aud` = client id, `iss` = Google, `exp`, nonce) and requires `email_verified`.
- User lookup: by Google `sub`; otherwise by email (the Google identity is **linked** to the existing password account, which keeps working); otherwise a new user without a password.
- Success: normal `hype_session` cookie and redirect to `${WEB_ORIGIN}/`. Any failure: redirect to `${WEB_ORIGIN}/login?error=google` with no details.
- Password login for an account without a password answers the same generic `401 Invalid email or password`.

## Troubleshooting

- `redirect_uri_mismatch` on Google's page: the console URI differs from `PUBLIC_API_URL + /auth/google/callback`.
- `Access blocked: app has not completed verification` / `access_denied`: the account is not in **Test users** (or publish the app).
- Back on `/login?error=google` with no Google error: check `fly logs` for `google login failed` (the reason is logged server-side only).
