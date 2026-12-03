import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { SESSION_COOKIE } from "../app.js";
import { users } from "../db/schema.js";
import { createCodeExchanger, createGoogleVerifier, GOOGLE_AUTH_URL } from "../lib/google.js";

const GOOGLE_COOKIE = "hype_google";
const b64url = (buf: Buffer) => buf.toString("base64url");
const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const googleQuery = z.object({ code: z.string().min(1).max(2048), state: z.string().min(1).max(256) });

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(200),
});

// Compared against when the email is unknown, so timing does not reveal registered emails.
const DUMMY_HASH = bcrypt.hashSync("dummy-password-for-timing", 10);

type PublicUser = { id: string; email: string; createdAt: Date; name: string | null; avatarUrl: string | null };
const toPublic = (u: PublicUser) => ({ id: u.id, email: u.email, createdAt: u.createdAt, name: u.name, avatarUrl: u.avatarUrl });

export const authRoutes: FastifyPluginAsync = async (app) => {
  async function startSession(reply: FastifyReply, userId: string) {
    const token = await reply.jwtSign({ sub: userId });
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: app.secureCookies,
      maxAge: 7 * 24 * 60 * 60,
    });
  }

  app.post("/register", { config: { rateLimit: app.routeLimit("auth") } }, async (req, reply) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid input" });
    const { email, password } = parsed.data;
    const passwordHash = await bcrypt.hash(password, 12);
    const [user] = await app.db.insert(users).values({ email, passwordHash }).onConflictDoNothing().returning();
    if (!user) return reply.code(409).send({ error: "Email already registered" });
    await startSession(reply, user.id);
    return reply.code(201).send({ user: toPublic(user) });
  });

  app.post("/login", { config: { rateLimit: app.routeLimit("auth") } }, async (req, reply) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return reply.code(401).send({ error: "Invalid email or password" });
    const [user] = await app.db.select().from(users).where(eq(users.email, parsed.data.email)).limit(1);
    // Google-only users have no hash: compare against the dummy so the answer and timing match an unknown email.
    const valid = await bcrypt.compare(parsed.data.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !valid) return reply.code(401).send({ error: "Invalid email or password" });
    await startSession(reply, user.id);
    return { user: toPublic(user) };
  });

  const google = app.google;
  if (google) {
    const redirectUri = `${google.publicApiUrl.replace(/\/+$/, "")}/auth/google/callback`;
    const exchangeCode = google.exchangeCode ?? createCodeExchanger(google.clientId, google.clientSecret);
    const verifyIdToken = google.verifyIdToken ?? createGoogleVerifier(google.clientId);
    const failure = (reply: FastifyReply) => {
      reply.clearCookie(GOOGLE_COOKIE, { path: "/" });
      return reply.redirect(`${app.webOrigin}/login?error=google`);
    };

    app.get("/google", { config: { rateLimit: app.routeLimit("auth") } }, async (_req, reply) => {
      const state = b64url(randomBytes(24));
      const verifier = b64url(randomBytes(32));
      const nonce = b64url(randomBytes(24));
      reply.setCookie(GOOGLE_COOKIE, JSON.stringify({ state, verifier, nonce }), {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: app.secureCookies,
        signed: true,
        maxAge: 600,
      });
      const params = new URLSearchParams({
        client_id: google.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
        nonce,
        code_challenge: b64url(createHash("sha256").update(verifier).digest()),
        code_challenge_method: "S256",
      });
      return reply.redirect(`${GOOGLE_AUTH_URL}?${params}`);
    });

    app.get("/google/callback", { config: { rateLimit: app.routeLimit("auth") } }, async (req, reply) => {
      try {
        const raw = req.cookies[GOOGLE_COOKIE];
        const unsigned = raw ? req.unsignCookie(raw) : null;
        const query = googleQuery.safeParse(req.query);
        if (!unsigned?.valid || !query.success) return failure(reply);
        const saved = z.object({ state: z.string(), verifier: z.string(), nonce: z.string() }).parse(JSON.parse(unsigned.value));
        if (!safeEqual(saved.state, query.data.state)) return failure(reply);

        const idToken = await exchangeCode({ code: query.data.code, codeVerifier: saved.verifier, redirectUri });
        const claims = await verifyIdToken(idToken);
        if (!claims.nonce || !safeEqual(claims.nonce, saved.nonce)) return failure(reply);
        if (claims.email_verified !== true || !claims.sub || !claims.email) return failure(reply);
        const email = claims.email.trim().toLowerCase();
        const profile = { name: claims.name ?? null, avatarUrl: claims.picture ?? null };

        let [user] = await app.db.select().from(users).where(eq(users.googleSub, claims.sub)).limit(1);
        if (!user) {
          [user] = await app.db.select().from(users).where(eq(users.email, email)).limit(1);
          if (user) {
            // An account with this verified email exists: link the Google identity to it.
            if (user.googleSub && user.googleSub !== claims.sub) return failure(reply);
            [user] = await app.db
              .update(users)
              .set({ googleSub: claims.sub, name: user.name ?? profile.name, avatarUrl: user.avatarUrl ?? profile.avatarUrl })
              .where(eq(users.id, user.id))
              .returning();
          } else {
            [user] = await app.db.insert(users).values({ email, googleSub: claims.sub, ...profile }).returning();
          }
        }
        reply.clearCookie(GOOGLE_COOKIE, { path: "/" });
        await startSession(reply, user.id);
        return reply.redirect(`${app.webOrigin}/`);
      } catch (err) {
        req.log.warn({ err: err instanceof Error ? err.message : String(err) }, "google login failed");
        return failure(reply);
      }
    });
  } else {
    const notConfigured = async (_req: unknown, reply: FastifyReply) => reply.code(404).send({ error: "Google login is not configured" });
    app.get("/google", notConfigured);
    app.get("/google/callback", notConfigured);
  }

  app.post("/logout", async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/me", { preHandler: app.requireUser }, async (req, reply) => {
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.sub)).limit(1);
    if (!user) return reply.code(401).send({ error: "Unauthorized" });
    return { user: toPublic(user) };
  });
};
