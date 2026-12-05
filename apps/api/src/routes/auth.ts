import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { SESSION_COOKIE } from "../app.js";
import { users } from "../db/schema.js";

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(200),
});

// Compared against when the email is unknown, so timing does not reveal registered emails.
const DUMMY_HASH = bcrypt.hashSync("dummy-password-for-timing", 10);

type PublicUser = { id: string; email: string; createdAt: Date };
const toPublic = (u: PublicUser) => ({ id: u.id, email: u.email, createdAt: u.createdAt });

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
    // Users without a hash (legacy Google-only accounts) cannot log in with a password: compare against the dummy so the answer and timing match an unknown email.
    const valid = await bcrypt.compare(parsed.data.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !valid) return reply.code(401).send({ error: "Invalid email or password" });
    await startSession(reply, user.id);
    return { user: toPublic(user) };
  });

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
