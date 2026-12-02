import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cutClip } from "../src/clips/cut.js";
import { selectHighlights, type Candidate } from "../src/clips/highlights.js";
import { HIGHLIGHTS, highlightsHandler, type HighlightsDeps } from "../src/clips/highlights-job.js";
import { notConfiguredLlm } from "../src/clips/llm.js";
import { localStorage } from "../src/clips/storage.js";
import { createHandlers } from "../src/transcription/setup.js";
import { loadConfig } from "../src/config.js";
import { episodes, transcripts, type TranscriptSegment } from "../src/db/schema.js";
import { findByKey } from "../src/queue/queue.js";
import { runOnce } from "../src/queue/worker.js";
import { probeDuration } from "../src/transcription/audio.js";
import { TRANSCRIBE, transcribeHandler } from "../src/transcription/transcribe-job.js";
import { FEED_URL, registerUser, setup } from "./helpers.js";

const silent = { info: () => {}, error: () => {} };

/** 10 s segments covering 0–600 s: "s0" at 0–10, "s1" at 10–20... */
const segments: TranscriptSegment[] = Array.from({ length: 60 }, (_, i) => ({ start: i * 10, end: i * 10 + 10, text: `s${i}` }));
const cand = (start: number, end: number, score: number, title = `c${start}`): Candidate => ({
  start, end, score, title, summary: `sum ${title}`, topics: ["t"],
});

describe("selectHighlights", () => {
  it("snaps start and end to the nearest segment boundaries", () => {
    const [h] = selectHighlights([cand(33, 77, 5)], segments);
    expect(h).toMatchObject({ start: 30, end: 80 });
  });

  it("keeps only clips between 20 and 75 seconds", () => {
    const out = selectHighlights([cand(0, 10, 9, "short"), cand(100, 120, 5, "min"), cand(200, 280, 7, "toolong"), cand(300, 400, 6, "way")], segments);
    const byTitle = Object.fromEntries(out.map((h) => [h.title, h]));
    expect(byTitle.short).toBeUndefined();
    expect(byTitle.min).toMatchObject({ start: 100, end: 120 });
    // Too long: trimmed back to the last segment boundary that fits in 75 s.
    expect(byTitle.toolong).toMatchObject({ start: 200, end: 270 });
    expect(byTitle.way).toMatchObject({ start: 300, end: 370 });
  });

  it("removes overlaps, higher score wins", () => {
    const out = selectHighlights([cand(100, 150, 5, "low"), cand(120, 170, 8, "high"), cand(170, 200, 3, "adjacent")], segments);
    expect(out.map((h) => h.title)).toEqual(["high", "adjacent"]);
  });

  it("returns the top 5 by score", () => {
    const many = Array.from({ length: 8 }, (_, i) => cand(i * 60, i * 60 + 30, i, `c${i}`));
    const out = selectHighlights(many, segments);
    expect(out.map((h) => h.title)).toEqual(["c7", "c6", "c5", "c4", "c3"]);
  });

  it("returns nothing without segments", () => {
    expect(selectHighlights([cand(0, 40, 1)], [])).toEqual([]);
  });
});

let ctx: Awaited<ReturnType<typeof setup>>;
let cookie: string;
let episodeId: string;

beforeEach(async () => {
  ctx = await setup();
  ({ cookie } = await registerUser(ctx.app));
  const podcastId = (await ctx.app.inject({ method: "POST", url: "/podcasts", headers: { cookie }, payload: { feedUrl: FEED_URL } })).json().podcast.id;
  episodeId = (await ctx.app.inject({ method: "GET", url: `/podcasts/${podcastId}/episodes` })).json().episodes[0].id;
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.client.close();
});

const seedTranscript = () =>
  ctx.db.insert(transcripts).values({ episodeId, language: "en", text: "x", segments, model: "m" });
const enqueueHighlights = () => ctx.client.query(
  `insert into jobs (type, key, payload) values ('highlights', 'highlights:${episodeId}', '{"episodeId":"${episodeId}"}')`,
);
const getClips = () => ctx.app.inject({ method: "GET", url: `/episodes/${episodeId}/clips` });

function fakeDeps(overrides: Partial<HighlightsDeps> = {}): HighlightsDeps & { calls: string[]; prompts: string[] } {
  const calls: string[] = [];
  const prompts: string[] = [];
  return {
    calls,
    prompts,
    llm: {
      model: "fake-llm",
      complete: async (p) => {
        prompts.push(p.user);
        return JSON.stringify({
          highlights: [
            { start: 31, end: 79, title: "Great moment", summary: "Something good", topics: ["ai", "code"], score: 9 },
            { start: 200, end: 230, title: "Second", summary: "Another", topics: [], score: 4 },
          ],
        });
      },
    },
    download: async (url) => void calls.push(`download ${url}`),
    cut: async (_input, start, end, dest) => {
      calls.push(`cut ${start}-${end}`);
      writeFileSync(dest, `audio ${start}-${end}`);
    },
    storage: ctx.storage,
    ...overrides,
  };
}

describe("highlights job", () => {
  it("stores clips with captions rebased to clip time and media in storage", async () => {
    await seedTranscript();
    await enqueueHighlights();
    const deps = fakeDeps();
    expect(await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(deps) }, silent)).toBe("done");
    expect(deps.calls).toEqual(["download https://cdn.example.com/ep2.mp3", "cut 30-80", "cut 200-230"]);
    expect(deps.prompts[0]).toContain("s3");

    const body = (await getClips()).json();
    expect(body.job).toMatchObject({ status: "done", error: null });
    expect(body.clips).toHaveLength(2);
    const [first, second] = body.clips;
    expect(first).toMatchObject({ startSec: 30, endSec: 80, title: "Great moment", summary: "Something good", topics: ["ai", "code"], score: 9 });
    expect(first.captions).toEqual([0, 1, 2, 3, 4].map((i) => ({ start: i * 10, end: i * 10 + 10, text: `s${i + 3}` })));
    expect(second.captions[0]).toEqual({ start: 0, end: 10, text: "s20" });
    expect(first.audioUrl).toMatch(/^\/media\/[0-9a-f-]{36}\.mp3$/);

    const media = await ctx.app.inject({ method: "GET", url: first.audioUrl });
    expect(media.statusCode).toBe(200);
    expect(media.headers["content-type"]).toBe("audio/mpeg");
    expect(media.body).toBe("audio 30-80");
  });

  it("replaces existing clips and removes their media when re-run", async () => {
    await seedTranscript();
    await enqueueHighlights();
    await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(fakeDeps()) }, silent);
    const before = (await getClips()).json().clips;
    await ctx.client.query("update jobs set status = 'queued'");
    const deps = fakeDeps({
      llm: { model: "x", complete: async () => JSON.stringify({ highlights: [{ start: 400, end: 440, title: "New", summary: "n", topics: [], score: 1 }] }) },
    });
    await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(deps) }, silent);
    const after = (await getClips()).json().clips;
    expect(after.map((c: { title: string }) => c.title)).toEqual(["New"]);
    expect((await ctx.app.inject({ method: "GET", url: before[0].audioUrl })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "GET", url: after[0].audioUrl })).statusCode).toBe(200);
  });

  it("treats invalid LLM output as a retryable error and stores nothing", async () => {
    await seedTranscript();
    await enqueueHighlights();
    for (const bad of ["not json", JSON.stringify({ highlights: [{ start: "a" }] }), JSON.stringify({ nope: 1 })]) {
      await ctx.client.query("update jobs set status = 'queued', attempts = 0, run_at = now()");
      const deps = fakeDeps({ llm: { model: "x", complete: async () => bad } });
      expect(await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(deps) }, silent)).toBe("retry");
      expect(deps.calls).toEqual([]);
    }
    const job = await findByKey(ctx.db, `highlights:${episodeId}`);
    expect(job).toMatchObject({ status: "queued", attempts: 1 });
    expect(job?.lastError).toMatch(/invalid|valid/i);
    expect((await ctx.client.query("select * from clips")).rows).toHaveLength(0);
  });

  it("fails fast without LLM_API_KEY and never downloads", async () => {
    await seedTranscript();
    await enqueueHighlights();
    const deps = fakeDeps({ llm: notConfiguredLlm });
    expect(await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(deps) }, silent)).toBe("failed");
    expect(deps.calls).toEqual([]);
    const body = (await getClips()).json();
    expect(body).toEqual({
      job: { status: "failed", progress: null, attempts: 1, error: "Highlights are not configured: set LLM_API_KEY" },
      clips: [],
    });
  });

  it("createHandlers without an LLM key fails permanently before doing any work", async () => {
    await seedTranscript();
    await enqueueHighlights();
    const handlers = createHandlers(loadConfig({ NODE_ENV: "test", STORAGE_DIR: ctx.storageDir }));
    expect(await runOnce(ctx.db, { [HIGHLIGHTS]: handlers[HIGHLIGHTS] }, silent)).toBe("failed");
    expect((await findByKey(ctx.db, `highlights:${episodeId}`))?.lastError).toBe("Highlights are not configured: set LLM_API_KEY");
  });

  it("fails permanently when the episode has no transcript", async () => {
    await enqueueHighlights();
    expect(await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(fakeDeps()) }, silent)).toBe("failed");
  });
});

describe("transcribe → highlights", () => {
  it("queues a highlights job when transcription succeeds", async () => {
    await ctx.app.inject({ method: "POST", url: `/episodes/${episodeId}/transcribe`, headers: { cookie } });
    const handler = transcribeHandler({
      download: async () => {},
      split: async (_i, dir) => [{ path: join(dir, "c.mp3"), offsetSec: 0 }],
      duration: async () => 60,
      transcriber: { model: "f", transcribe: async () => ({ language: "en", segments: [{ start: 0, end: 5, text: "hi" }] }) },
    });
    expect(await runOnce(ctx.db, { [TRANSCRIBE]: handler }, silent)).toBe("done");
    expect(await findByKey(ctx.db, `highlights:${episodeId}`)).toMatchObject({ type: "highlights", status: "queued", payload: { episodeId } });
    expect((await getClips()).json().job.status).toBe("queued");
  });

  it("does not queue highlights when transcription fails", async () => {
    await ctx.app.inject({ method: "POST", url: `/episodes/${episodeId}/transcribe`, headers: { cookie } });
    const handler = transcribeHandler({
      download: async () => { throw new Error("boom"); },
      split: async () => [],
      duration: async () => 0,
      transcriber: { model: "f", transcribe: async () => ({ language: null, segments: [] }) },
    });
    await runOnce(ctx.db, { [TRANSCRIBE]: handler }, silent);
    expect(await findByKey(ctx.db, `highlights:${episodeId}`)).toBeNull();
  });
});

describe("clips API", () => {
  async function seedClip() {
    await seedTranscript();
    await enqueueHighlights();
    await runOnce(ctx.db, { [HIGHLIGHTS]: highlightsHandler(fakeDeps()) }, silent);
    return (await getClips()).json().clips[0];
  }

  it("reports status none and no clips before any job", async () => {
    expect((await getClips()).json()).toEqual({ job: { status: "none", progress: null, attempts: 0, error: null }, clips: [] });
  });

  it("returns 404 for unknown episodes", async () => {
    for (const id of ["00000000-0000-0000-0000-000000000000", "nope"]) {
      const res = await ctx.app.inject({ method: "GET", url: `/episodes/${id}/clips` });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Episode not found" });
    }
  });

  it("GET /clips/:id returns clip, episode and podcast", async () => {
    const clip = await seedClip();
    const res = await ctx.app.inject({ method: "GET", url: `/clips/${clip.id}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.clip).toMatchObject({ id: clip.id, title: "Great moment", startSec: 30, audioUrl: clip.audioUrl });
    expect(body.episode).toMatchObject({ id: episodeId, audioUrl: "https://cdn.example.com/ep2.mp3" });
    expect(body.podcast).toMatchObject({ title: expect.any(String) });
    const [ep] = await ctx.db.select().from(episodes);
    expect(body.episode.title).toBeTypeOf("string");
    expect(ep).toBeDefined();
  });

  it("GET /clips/:id returns 404 for unknown or malformed ids", async () => {
    for (const id of ["00000000-0000-0000-0000-000000000000", "nope"]) {
      const res = await ctx.app.inject({ method: "GET", url: `/clips/${id}` });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Clip not found" });
    }
  });

  it("GET /media/:key supports byte ranges", async () => {
    const clip = await seedClip();
    const res = await ctx.app.inject({ method: "GET", url: clip.audioUrl, headers: { range: "bytes=0-4" } });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 0-4/11");
    expect(res.body).toBe("audio");
  });

  it("GET /media/:key rejects unsafe keys and unknown files with 404", async () => {
    writeFileSync(join(ctx.storageDir, "secret.txt"), "secret");
    const keys = ["secret.txt", "..%2F..%2Fpackage.json", "%2e%2e%2fsecret.txt", "..%5Csecret.txt", "00000000-0000-0000-0000-000000000000.mp3", "x.mp3"];
    for (const key of keys) {
      const res = await ctx.app.inject({ method: "GET", url: `/media/${key}` });
      expect(res.statusCode, key).toBe(404);
      expect(res.body).not.toContain("secret");
    }
  });
});

describe("local storage", () => {
  it("only accepts generated keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hype-test-"));
    try {
      const storage = localStorage(join(dir, "nested"));
      const src = join(dir, "src.mp3");
      writeFileSync(src, "abc");
      await expect(storage.save("../evil.mp3", src)).rejects.toThrow(/key/i);
      await storage.save("11111111-1111-1111-1111-111111111111.mp3", src);
      expect(readFileSync(join(dir, "nested", "11111111-1111-1111-1111-111111111111.mp3"), "utf8")).toBe("abc");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cutClip", () => {
  it("cuts a real audio segment with ffmpeg", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hype-test-"));
    try {
      const src = join(dir, "tone.wav");
      execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=60", src]);
      const out = join(dir, "clip.mp3");
      await cutClip(src, 10, 35, out);
      expect(existsSync(out)).toBe(true);
      expect(await probeDuration(out)).toBeCloseTo(25, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
