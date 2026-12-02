import { afterEach, describe, expect, it } from "vitest";
import { clips, transcripts } from "../src/db/schema.js";
import { FEED_URL, registerUser, setup } from "./helpers.js";

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  await ctx?.client.close();
  ctx = undefined;
});

const countUsers = async (c: Ctx) => (await c.client.query<{ n: number }>("select count(*)::int as n from users")).rows[0].n;
const TOO_MANY = { error: "Too many requests" };

describe("rate limiting", () => {
  it("answers 429 with the exact body after the configured login limit", async () => {
    ctx = await setup({ rateLimit: { global: 1000, auth: 2, write: 100, windowMs: 60_000 } });
    const login = () => ctx!.app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "wrongwrong" } });
    expect((await login()).statusCode).toBe(401);
    expect((await login()).statusCode).toBe(401);
    const blocked = await login();
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(TOO_MANY);
    expect(blocked.headers["retry-after"]).toBeDefined();
  });

  it("a rate-limited register creates no user and leaves existing ones untouched", async () => {
    ctx = await setup({ rateLimit: { global: 1000, auth: 2, write: 100, windowMs: 60_000 } });
    expect((await registerUser(ctx.app, "one@example.com")).res.statusCode).toBe(201);
    expect((await registerUser(ctx.app, "two@example.com")).res.statusCode).toBe(201);
    const { res } = await registerUser(ctx.app, "three@example.com");
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual(TOO_MANY);
    expect(res.cookies).toHaveLength(0);
    expect(await countUsers(ctx)).toBe(2);
  });

  it("limits POST /podcasts per user, not across users", async () => {
    ctx = await setup({ rateLimit: { global: 1000, auth: 100, write: 2, windowMs: 60_000 } });
    const ana = (await registerUser(ctx.app, "ana@example.com")).cookie;
    const bob = (await registerUser(ctx.app, "bob@example.com")).cookie;
    const imp = (cookie: string) => ctx!.app.inject({ method: "POST", url: "/podcasts", headers: { cookie }, payload: { feedUrl: FEED_URL } });
    expect((await imp(ana)).statusCode).toBe(201);
    expect((await imp(ana)).statusCode).toBe(200);
    const blocked = await imp(ana);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(TOO_MANY);
    expect((await imp(bob)).statusCode).toBe(200);
  });

  it("limits POST /episodes/:id/transcribe and queues nothing when rejected", async () => {
    ctx = await setup({ rateLimit: { global: 1000, auth: 100, write: 2, windowMs: 60_000 } });
    const cookie = (await registerUser(ctx.app)).cookie;
    const id = "00000000-0000-4000-8000-000000000000";
    const tr = () => ctx!.app.inject({ method: "POST", url: `/episodes/${id}/transcribe`, headers: { cookie } });
    expect((await tr()).statusCode).toBe(404);
    expect((await tr()).statusCode).toBe(404);
    const blocked = await tr();
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(TOO_MANY);
    const jobs = await ctx.client.query<{ n: number }>("select count(*)::int as n from jobs");
    expect(jobs.rows[0].n).toBe(0);
  });

  it("applies a global default to every route", async () => {
    ctx = await setup({ rateLimit: { global: 2, auth: 100, write: 100, windowMs: 60_000 } });
    expect((await ctx.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    const blocked = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(TOO_MANY);
  });
});

describe("security headers", () => {
  it("sets helmet headers suited to a JSON API that streams media cross-origin", async () => {
    ctx = await setup();
    const res = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    const media = await ctx.app.inject({ method: "GET", url: "/media/nope.mp3" });
    expect(media.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  });
});

describe("GET /metrics", () => {
  async function seed(c: Ctx) {
    const { cookie } = await registerUser(c.app);
    const podcastId = (await c.app.inject({ method: "POST", url: "/podcasts", headers: { cookie }, payload: { feedUrl: FEED_URL } })).json().podcast.id;
    const eps = (await c.app.inject({ method: "GET", url: `/podcasts/${podcastId}/episodes` })).json().episodes as { id: string }[];
    const seg = [{ start: 0, end: 5, text: "hi" }];
    await c.db.insert(transcripts).values([
      { episodeId: eps[0].id, text: "x", segments: seg, model: "m", audioSeconds: 600, processingMs: 1000 },
      { episodeId: eps[1].id, text: "x", segments: seg, model: "m", audioSeconds: 1800, processingMs: 3000 },
    ]);
    await c.db.insert(clips).values(
      [0, 100, 200].map((s, i) => ({ episodeId: eps[0].id, startSec: s, endSec: s + 30, title: `t${i}`, summary: "s", topics: [], score: 1, audioKey: `k${i}.mp3`, captions: seg })),
    );
    await c.client.query(`
      insert into jobs (type, key, payload, status) values
        ('transcribe', 'transcribe:a', '{}', 'done'),
        ('transcribe', 'transcribe:b', '{}', 'done'),
        ('transcribe', 'transcribe:c', '{}', 'failed'),
        ('transcribe', 'transcribe:d', '{}', 'queued'),
        ('highlights', 'highlights:a', '{}', 'running')`);
  }

  it("reports job counts, processing times, audio minutes, clips and estimated cost", async () => {
    ctx = await setup();
    await seed(ctx);
    const res = await ctx.app.inject({ method: "GET", url: "/metrics" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      jobs: {
        transcribe: { queued: 1, running: 0, done: 2, failed: 1 },
        highlights: { queued: 0, running: 1, done: 0, failed: 0 },
      },
      transcripts: { count: 2, avgProcessingMs: 2000, p95ProcessingMs: 2900, audioMinutes: 40 },
      clips: { total: 3 },
      cost: { usdPerAudioMinute: 0.006, estimatedTranscriptionUsd: 0.24 },
    });
  });

  it("returns zeros and null timings when there is no data", async () => {
    ctx = await setup();
    const res = await ctx.app.inject({ method: "GET", url: "/metrics" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      jobs: {},
      transcripts: { count: 0, avgProcessingMs: null, p95ProcessingMs: null, audioMinutes: 0 },
      clips: { total: 0 },
      cost: { usdPerAudioMinute: 0.006, estimatedTranscriptionUsd: 0 },
    });
  });

  it("uses the configured price per audio minute", async () => {
    ctx = await setup({ costPerAudioMinute: 0.01 });
    await seed(ctx);
    const body = (await ctx.app.inject({ method: "GET", url: "/metrics" })).json();
    expect(body.cost).toEqual({ usdPerAudioMinute: 0.01, estimatedTranscriptionUsd: 0.4 });
  });

  it("requires the bearer token when METRICS_TOKEN is set", async () => {
    ctx = await setup({ metricsToken: "s3cret-token" });
    const none = await ctx.app.inject({ method: "GET", url: "/metrics" });
    expect(none.statusCode).toBe(401);
    expect(none.json()).toEqual({ error: "Unauthorized" });
    const wrong = await ctx.app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer nope" } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).not.toHaveProperty("jobs");
    const ok = await ctx.app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer s3cret-token" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toHaveProperty("clips.total", 0);
  });
});
