import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import { createGoogleVerifier, type GoogleClaims } from "../src/lib/google.js";
import { registerUser, setup } from "./helpers.js";

const WEB = "http://localhost:3000";
const FAIL = `${WEB}/login?error=google`;

let ctx: Awaited<ReturnType<typeof setup>> | undefined;
afterEach(async () => {
  await ctx?.app.close();
  await ctx?.client.close();
  ctx = undefined;
});

/** Setup with Google configured and faked: the token exchange and ID-token check never touch the network. */
async function withGoogle(claimsFor: (nonce: string) => Partial<GoogleClaims> | null = (nonce) => ({ nonce })) {
  const exchanged: { code: string; codeVerifier: string; redirectUri: string }[] = [];
  let lastNonce = "";
  const c = await setup({
    google: {
      clientId: "client-123.apps.googleusercontent.com",
      clientSecret: "secret-xyz",
      publicApiUrl: "https://hype.example.com/api",
      exchangeCode: async (a) => {
        exchanged.push(a);
        return "fake-id-token";
      },
      verifyIdToken: async () => {
        const claims = claimsFor(lastNonce);
        if (!claims) throw new Error("bad token");
        return {
          sub: "g-sub-1",
          email: "ana@example.com",
          email_verified: true,
          name: "Ana Perez",
          picture: "https://lh3.example.com/a.png",
          nonce: lastNonce,
          ...claims,
        } as GoogleClaims;
      },
    },
  });
  ctx = c;
  /** Starts the flow and returns the state + cookie to present on the callback. */
  async function start() {
    const res = await c.app.inject({ method: "GET", url: "/auth/google" });
    const url = new URL(res.headers.location as string);
    lastNonce = url.searchParams.get("nonce") ?? "";
    const stateCookie = res.cookies.find((x) => x.name === "hype_google");
    return { res, url, state: url.searchParams.get("state") ?? "", cookie: `hype_google=${stateCookie?.value}` };
  }
  return { c, start, exchanged };
}

const countUsers = async () => (await ctx!.client.query<{ n: number }>("select count(*)::int as n from users")).rows[0].n;

describe("GET /auth/google", () => {
  it("redirects to Google with client_id, redirect_uri, scope, state, PKCE and nonce, and sets the state cookie", async () => {
    const { start } = await withGoogle();
    const { res, url } = await start();
    expect(res.statusCode).toBe(302);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("client-123.apps.googleusercontent.com");
    expect(url.searchParams.get("redirect_uri")).toBe("https://hype.example.com/api/auth/google/callback");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("nonce")).toBeTruthy();
    const cookie = res.cookies.find((x) => x.name === "hype_google");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    expect(cookie?.maxAge).toBe(600);
  });

  it("answers 404 when Google login is not configured", async () => {
    ctx = await setup();
    for (const url of ["/auth/google", "/auth/google/callback?code=x&state=y"]) {
      const res = await ctx.app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Google login is not configured" });
    }
  });
});

describe("GET /auth/google/callback", () => {
  it("sends bad, mismatched or missing state to /login?error=google and creates no user", async () => {
    const { c, start, exchanged } = await withGoogle();
    const { cookie } = await start();
    const cases = [
      { url: "/auth/google/callback?code=abc&state=wrong", cookie },
      { url: "/auth/google/callback?code=abc", cookie },
      { url: "/auth/google/callback?code=abc&state=anything", cookie: undefined },
      { url: "/auth/google/callback?code=abc&state=anything", cookie: "hype_google=tampered.value" },
      { url: "/auth/google/callback?error=access_denied&state=x", cookie },
    ];
    for (const t of cases) {
      const res = await c.app.inject({ method: "GET", url: t.url, headers: t.cookie ? { cookie: t.cookie } : {} });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(FAIL);
      expect(res.cookies.find((x) => x.name === "hype_session")).toBeUndefined();
    }
    expect(exchanged).toHaveLength(0);
    expect(await countUsers()).toBe(0);
  });

  it("creates a user, starts a session and redirects home on a valid callback", async () => {
    const { c, start, exchanged } = await withGoogle();
    const { state, cookie } = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/`);
    expect(exchanged).toHaveLength(1);
    expect(exchanged[0].code).toBe("abc");
    expect(exchanged[0].redirectUri).toBe("https://hype.example.com/api/auth/google/callback");
    expect(exchanged[0].codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    const session = res.cookies.find((x) => x.name === "hype_session");
    expect(session?.httpOnly).toBe(true);
    expect(await countUsers()).toBe(1);
    const me = await c.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: `hype_session=${session?.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: "ana@example.com", name: "Ana Perez", avatarUrl: "https://lh3.example.com/a.png" });
    expect(me.json().user).not.toHaveProperty("passwordHash");
  });

  it("rejects a replay of the state without the matching cookie and a nonce mismatch", async () => {
    const { c, start } = await withGoogle(() => ({ nonce: "someone-elses-nonce" }));
    const { state, cookie } = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(res.headers.location).toBe(FAIL);
    expect(await countUsers()).toBe(0);
  });

  it("links the Google identity to an existing password account with the same email", async () => {
    const { c, start } = await withGoogle();
    const { cookie: sessionCookie } = await registerUser(c.app, "ana@example.com");
    const { state, cookie } = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(res.headers.location).toBe(`${WEB}/`);
    expect(await countUsers()).toBe(1);
    const row = (await c.client.query<{ google_sub: string; password_hash: string }>("select google_sub, password_hash from users")).rows[0];
    expect(row.google_sub).toBe("g-sub-1");
    expect(row.password_hash).toBeTruthy();
    const sessionUser = (await c.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: sessionCookie } })).json().user.id;
    const googleSession = res.cookies.find((x) => x.name === "hype_session");
    const googleUser = (await c.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: `hype_session=${googleSession?.value}` } })).json().user.id;
    expect(googleUser).toBe(sessionUser);
    const login = await c.app.inject({ method: "POST", url: "/auth/login", payload: { email: "ana@example.com", password: "supersecret1" } });
    expect(login.statusCode).toBe(200);
  });

  it("finds a returning user by googleSub even if the email changed", async () => {
    const { c, start } = await withGoogle();
    let s = await start();
    await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${s.state}`, headers: { cookie: s.cookie } });
    await c.client.query("update users set email = 'new@example.com'");
    s = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${s.state}`, headers: { cookie: s.cookie } });
    expect(res.headers.location).toBe(`${WEB}/`);
    expect(await countUsers()).toBe(1);
  });

  it("rejects an unverified email and creates nothing", async () => {
    const { c, start } = await withGoogle((nonce) => ({ nonce, email_verified: false }));
    const { state, cookie } = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(res.headers.location).toBe(FAIL);
    expect(res.cookies.find((x) => x.name === "hype_session")).toBeUndefined();
    expect(await countUsers()).toBe(0);
  });

  it("does not link an unverified email to an existing account", async () => {
    const { c, start } = await withGoogle((nonce) => ({ nonce, email_verified: false }));
    await registerUser(c.app, "ana@example.com");
    const { state, cookie } = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(res.headers.location).toBe(FAIL);
    const row = (await c.client.query<{ google_sub: string | null }>("select google_sub from users")).rows[0];
    expect(row.google_sub).toBeNull();
  });

  it("redirects to the error page when the token exchange or verification fails", async () => {
    const { c, start } = await withGoogle(() => null);
    const { state, cookie } = await start();
    const res = await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(res.headers.location).toBe(FAIL);
    expect(await countUsers()).toBe(0);
  });
});

describe("password login for Google-only users", () => {
  it("returns the same generic 401 and never succeeds", async () => {
    const { c, start } = await withGoogle();
    const { state, cookie } = await start();
    await c.app.inject({ method: "GET", url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie } });
    const gone = await c.app.inject({ method: "POST", url: "/auth/login", payload: { email: "nobody@example.com", password: "supersecret1" } });
    for (const password of ["supersecret1", "dummy-password-for-timing", ""]) {
      const res = await c.app.inject({ method: "POST", url: "/auth/login", payload: { email: "ana@example.com", password } });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Invalid email or password" });
    }
    expect(gone.json()).toEqual({ error: "Invalid email or password" });
  });
});

describe("createGoogleVerifier (real verification path, local keys)", () => {
  const CLIENT = "client-123";
  async function make() {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    const verify = createGoogleVerifier(CLIENT, createLocalJWKSet({ keys: [jwk] }));
    const sign = (o: { aud?: string; iss?: string; exp?: string; key?: CryptoKey } = {}) =>
      new SignJWT({ email: "a@b.co", email_verified: true, nonce: "n1" })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setSubject("sub-1")
        .setAudience(o.aud ?? CLIENT)
        .setIssuer(o.iss ?? "https://accounts.google.com")
        .setIssuedAt()
        .setExpirationTime(o.exp ?? "5m")
        .sign(o.key ?? privateKey);
    return { verify, sign };
  }

  it("accepts a valid token with either Google issuer form", async () => {
    const { verify, sign } = await make();
    expect((await verify(await sign())).sub).toBe("sub-1");
    expect((await verify(await sign({ iss: "accounts.google.com" }))).email).toBe("a@b.co");
  });

  it("rejects wrong audience, wrong issuer, expired and badly signed tokens", async () => {
    const { verify, sign } = await make();
    const other = await generateKeyPair("RS256");
    await expect(verify(await sign({ aud: "someone-else" }))).rejects.toThrow();
    await expect(verify(await sign({ iss: "https://evil.example.com" }))).rejects.toThrow();
    await expect(verify(await sign({ exp: "-1m" }))).rejects.toThrow();
    await expect(verify(await sign({ key: other.privateKey }))).rejects.toThrow();
  });
});
