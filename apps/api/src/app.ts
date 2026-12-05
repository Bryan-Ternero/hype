import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Storage } from "./clips/storage.js";
import type { Db } from "./db/client.js";
import type { ResolveTimeouts } from "./lib/resolve.js";
import type { FetchFeed } from "./lib/rss.js";
import { execYtDlp, type YtDlpRunner } from "./lib/youtube.js";
import { authRoutes } from "./routes/auth.js";
import { clipRoutes } from "./routes/clips.js";
import { dubRoutes } from "./routes/dubs.js";
import { importRoutes } from "./routes/import.js";
import { episodeRoutes } from "./routes/episodes.js";
import { metricsRoutes } from "./routes/metrics.js";
import { podcastRoutes } from "./routes/podcasts.js";
import { searchRoutes } from "./routes/search.js";
import { socialRoutes } from "./routes/social.js";

export const SESSION_COOKIE = "hype_session";

export interface AppOptions {
  db: Db;
  jwtSecret: string;
  webOrigin: string;
  secureCookies: boolean;
  fetchFeed: FetchFeed;
  /** HTTP client for the Spotify oEmbed and iTunes lookups (defaults to global fetch). */
  httpFetch?: typeof fetch;
  /** yt-dlp runner for YouTube imports (defaults to the `yt-dlp` binary on PATH). */
  ytdlp?: YtDlpRunner;
  storage: Storage;
  logger?: boolean;
  /** Set when running behind a reverse proxy so rate limits see the real client IP. */
  trustProxy?: false | number;
  metricsEnabled?: boolean;
  rateLimit?: Partial<RateLimitOptions>;
  /** Bearer token required by GET /metrics; when empty the endpoint is public. */
  metricsToken?: string | null;
  /** USD per transcribed audio minute, used for the cost estimate in /metrics. */
  costPerAudioMinute?: number;
  /** Overall deadline for POST /import resolution, in ms (default 8000). */
  importDeadlineMs?: number;
  /** Per-hop timeouts of the Spotify/iTunes/feed lookups, in ms (defaults 4000/4000/6000). */
  resolveTimeouts?: Partial<ResolveTimeouts>;
}

export interface RateLimitOptions {
  /** Requests per window per client for every route. */
  global: number;
  /** POST /auth/login and /auth/register, per IP. */
  auth: number;
  /** POST /podcasts, POST /import, /episodes/:id/transcribe and /clips/:id/dub, per user (IP when anonymous). */
  write: number;
  windowMs: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitOptions = { global: 600, auth: 10, write: 20, windowMs: 60_000 };

type RouteRateLimit = { max: number; timeWindow: number; keyGenerator?: (req: FastifyRequest) => string };

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    fetchFeed: FetchFeed;
    httpFetch: typeof fetch;
    ytdlp: YtDlpRunner;
    storage: Storage;
    secureCookies: boolean;
    webOrigin: string;
    importDeadlineMs: number;
    resolveTimeouts: Partial<ResolveTimeouts>;
    /** Per-route rate limit config for `config.rateLimit`. */
    routeLimit: (kind: "auth" | "write") => RouteRateLimit;
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Session user id when a valid cookie is present, otherwise null. Never replies 401. */
    optionalUserId: (req: FastifyRequest) => Promise<string | null>;
  }
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({
    logger: opts.logger ?? false,
    // Trust exactly N proxy hops: the client IP is the address the outermost trusted proxy saw.
    // (A plain number is not honored by this Fastify version, so pass a hop-count function.)
    trustProxy: opts.trustProxy ? (_addr: string, hop: number) => hop < (opts.trustProxy as number) : false,
  });
  app.decorate("db", opts.db);
  app.decorate("fetchFeed", opts.fetchFeed);
  app.decorate("httpFetch", opts.httpFetch ?? fetch);
  app.decorate("ytdlp", opts.ytdlp ?? execYtDlp("yt-dlp"));
  app.decorate("storage", opts.storage);
  app.decorate("secureCookies", opts.secureCookies);
  app.decorate("webOrigin", opts.webOrigin);
  app.decorate("importDeadlineMs", opts.importDeadlineMs ?? 8000);
  app.decorate("resolveTimeouts", opts.resolveTimeouts ?? {});

  await app.register(cors, { origin: opts.webOrigin, credentials: true });
  // Only parses cookies; the session JWT cookie is verified by @fastify/jwt.
  await app.register(cookie);
  // A JSON API: no scripts or framing. Media is loaded by the web app from another origin,
  // so the resource policy must be cross-origin (cors still decides who can read responses).
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "no-referrer" },
    xFrameOptions: { action: "deny" },
  });
  await app.register(jwt, {
    secret: opts.jwtSecret,
    cookie: { cookieName: SESSION_COOKIE, signed: false },
    sign: { expiresIn: "7d" },
  });

  const limits = { ...DEFAULT_RATE_LIMITS, ...opts.rateLimit };
  await app.register(rateLimit, {
    global: true,
    max: limits.global,
    timeWindow: limits.windowMs,
    errorResponseBuilder: () => ({ statusCode: 429, error: "Too many requests" }),
  });
  /** Authenticated routes are limited per user (so shared IPs do not interfere); anonymous ones per IP. */
  const userOrIp = (req: FastifyRequest) => {
    try {
      const token = req.cookies[SESSION_COOKIE];
      if (token) return `user:${app.jwt.verify<{ sub: string }>(token).sub}`;
    } catch {
      // invalid or expired cookie: fall through to the IP
    }
    return `ip:${req.ip}`;
  };
  app.decorate("routeLimit", (kind: "auth" | "write") =>
    kind === "auth"
      ? { max: limits.auth, timeWindow: limits.windowMs }
      : { max: limits.write, timeWindow: limits.windowMs, keyGenerator: userOrIp },
  );

  app.decorate("requireUser", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify();
    } catch {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });

  app.decorate("optionalUserId", async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
      return req.user.sub;
    } catch {
      return null;
    }
  });

  app.setErrorHandler((err: { statusCode?: number; validation?: unknown }, req, reply) => {
    if (err.statusCode === 429) return reply.code(429).send({ error: "Too many requests" });
    if (err.validation) return reply.code(400).send({ error: "Invalid input" });
    req.log.error(err);
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    return reply.code(status).send({ error: status === 500 ? "Internal server error" : "Bad request" });
  });

  app.get("/", async () => ({ name: "Hype API", app: opts.webOrigin, health: "/health" }));
  app.get("/health", async () => ({ ok: true }));
  if (opts.metricsEnabled ?? true) await app.register(metricsRoutes, { token: opts.metricsToken || null, costPerAudioMinute: opts.costPerAudioMinute ?? 0.006 });
  await app.register(authRoutes, { prefix: "/auth" });
  await app.register(podcastRoutes, { prefix: "/podcasts" });
  await app.register(importRoutes, { prefix: "/import" });
  await app.register(episodeRoutes, { prefix: "/episodes" });
  await app.register(clipRoutes);
  await app.register(dubRoutes);
  await app.register(socialRoutes);
  await app.register(searchRoutes);
  return app;
}
