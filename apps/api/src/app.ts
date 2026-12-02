import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Db } from "./db/client.js";
import type { FetchFeed } from "./lib/rss.js";
import { authRoutes } from "./routes/auth.js";
import { podcastRoutes } from "./routes/podcasts.js";

export const SESSION_COOKIE = "hype_session";

export interface AppOptions {
  db: Db;
  jwtSecret: string;
  webOrigin: string;
  secureCookies: boolean;
  fetchFeed: FetchFeed;
  logger?: boolean;
}

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    fetchFeed: FetchFeed;
    secureCookies: boolean;
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false });
  app.decorate("db", opts.db);
  app.decorate("fetchFeed", opts.fetchFeed);
  app.decorate("secureCookies", opts.secureCookies);

  await app.register(cors, { origin: opts.webOrigin, credentials: true });
  await app.register(cookie);
  await app.register(jwt, {
    secret: opts.jwtSecret,
    cookie: { cookieName: SESSION_COOKIE, signed: false },
    sign: { expiresIn: "7d" },
  });

  app.decorate("requireUser", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify();
    } catch {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });

  app.setErrorHandler((err: { statusCode?: number; validation?: unknown }, req, reply) => {
    if (err.validation) return reply.code(400).send({ error: "Invalid input" });
    req.log.error(err);
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    return reply.code(status).send({ error: status === 500 ? "Internal server error" : "Bad request" });
  });

  app.get("/health", async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: "/auth" });
  await app.register(podcastRoutes, { prefix: "/podcasts" });
  return app;
}
