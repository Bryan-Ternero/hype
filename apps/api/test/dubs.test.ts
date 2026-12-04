import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alignSegments } from "../src/dubs/align.js";
import { assembleDub } from "../src/dubs/audio.js";
import { DUB, dubHandler, dubKey, type DubDeps } from "../src/dubs/dub-job.js";
import { normalizeLanguage, otherLanguage } from "../src/dubs/lang.js";
import { piperTts, PIPER_MISSING } from "../src/dubs/piper.js";
import { parseTranslation } from "../src/dubs/translate.js";
import type { Llm } from "../src/clips/llm.js";
import { clipDubs, clips, episodes, transcripts, type TranscriptSegment } from "../src/db/schema.js";
import { findByKey } from "../src/queue/queue.js";
import { PermanentJobError, runOnce } from "../src/queue/worker.js";
import { probeDuration } from "../src/transcription/audio.js";
import { FEED_URL, registerUser, setup } from "./helpers.js";

const silent = { info: () => {}, error: () => {} };

describe("language normalization", () => {
  it("maps Whisper names and codes to en/es", () => {
    expect(normalizeLanguage("English")).toBe("en");
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage(" EN-us ")).toBe("en");
    expect(normalizeLanguage("Spanish")).toBe("es");
    expect(normalizeLanguage("es")).toBe("es");
    expect(normalizeLanguage("Español")).toBe("es");
  });
  it("returns null for unsupported or missing languages", () => {
    expect(normalizeLanguage("French")).toBeNull();
    expect(normalizeLanguage(null)).toBeNull();
    expect(normalizeLanguage("")).toBeNull();
  });
  it("picks the other language", () => {
    expect(otherLanguage("en")).toBe("es");
    expect(otherLanguage("es")).toBe("en");
  });
});

describe("parseTranslation", () => {
  const ok = JSON.stringify({ title: "T", summary: "S", segments: ["a", "b"] });
  it("accepts a valid answer", () => {
    expect(parseTranslation(ok, 2)).toEqual({ title: "T", summary: "S", segments: ["a", "b"] });
  });
  it("rejects a mismatched segment count with a retryable error", () => {
    try {
      parseTranslation(ok, 3);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(PermanentJobError);
      expect((err as Error).message).toContain("2 segments instead of 3");
    }
  });
  it("rejects invalid JSON and wrong shapes with retryable errors", () => {
    for (const raw of ["not json", JSON.stringify({ title: "T" }), JSON.stringify({ title: "T", summary: "S", segments: [1] })]) {
      try {
        parseTranslation(raw, 1);
        expect.unreachable();
      } catch (err) {
        expect(err).not.toBeInstanceOf(PermanentJobError);
      }
    }
  });
});

describe("alignSegments", () => {
  const slots = [
    { start: 0, end: 10 },
    { start: 10, end: 20 },
    { start: 20, end: 30 },
  ];
  it("leaves segments that fit untouched and pads the gaps with silence", () => {
    const r = alignSegments([{ start: 2, end: 10 }, { start: 12, end: 20 }], [4, 5]);
    expect(r.segments).toEqual([
      { start: 2, end: 6, tempo: 1, padBefore: 2 },
      { start: 12, end: 17, tempo: 1, padBefore: 6 },
    ]);
    expect(r.totalDuration).toBe(17);
  });
  it("speeds up a segment longer than its slot, up to 1.5x", () => {
    const r = alignSegments(slots, [12, 15, 5]);
    expect(r.segments[0]).toMatchObject({ start: 0, end: 10, tempo: 1.2, padBefore: 0 });
    expect(r.segments[1]).toMatchObject({ start: 10, end: 20, tempo: 1.5, padBefore: 0 });
    expect(r.segments[2]).toMatchObject({ start: 20, end: 25, tempo: 1 });
  });
  it("caps the speed-up and pushes the following segments when it still overflows", () => {
    const r = alignSegments(slots, [30, 5, 5]);
    // 30 s at 1.5x = 20 s, so segment 1 cannot start at 10 s.
    expect(r.segments[0]).toMatchObject({ start: 0, end: 20, tempo: 1.5 });
    expect(r.segments[1]).toMatchObject({ start: 20, end: 25, tempo: 1, padBefore: 0 });
    expect(r.segments[2]).toMatchObject({ start: 25, end: 30 });
    // Never starts before its original slot.
    expect(r.segments[2].padBefore).toBe(0);
  });
  it("pads the end to the clip duration when asked, and never truncates", () => {
    expect(alignSegments([{ start: 0, end: 10 }], [4], { minDuration: 10 }).totalDuration).toBe(10);
    expect(alignSegments([{ start: 0, end: 10 }], [30], { minDuration: 10 }).totalDuration).toBe(20);
  });
  it("rejects mismatched inputs", () => {
    expect(() => alignSegments(slots, [1])).toThrow();
  });
});

describe("dub pipeline with real ffmpeg", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hype-dubtest-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const sine = (name: string, seconds: number) => {
    const p = join(dir, name);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-ar", "22050", "-ac", "1", p]);
    return p;
  };

  it("concatenates, speeds up and pads segment WAVs into one MP3 of the planned duration", async () => {
    const slots = [{ start: 1, end: 4 }, { start: 5, end: 7 }, { start: 8, end: 10 }];
    const wavs = [sine("a.wav", 2), sine("b.wav", 3), sine("c.wav", 1)];
    const plan = alignSegments(slots, [2, 3, 1], { minDuration: 12 });
    // b: 3 s in a 2 s slot -> 1.5x -> 2 s.
    expect(plan.segments[1].tempo).toBe(1.5);
    expect(plan.totalDuration).toBe(12);
    const out = join(dir, "dub.mp3");
    await assembleDub({ segments: plan.segments.map((s, i) => ({ wav: wavs[i], tempo: s.tempo, padBefore: s.padBefore })), totalDuration: plan.totalDuration, dest: out });
    expect(existsSync(out)).toBe(true);
    expect(Math.abs((await probeDuration(out)) - 12)).toBeLessThan(0.3);
  });

  it("can mix the original audio underneath", async () => {
    const wav = sine("a.wav", 2);
    const original = sine("orig.wav", 6);
    const out = join(dir, "mixed.mp3");
    await assembleDub({ segments: [{ wav, tempo: 1, padBefore: 0 }], totalDuration: 6, dest: out, original: { path: original, volume: 0.1 } });
    expect(Math.abs((await probeDuration(out)) - 6)).toBeLessThan(0.3);
  });
});

describe("piperTts", () => {
  it("fails permanently with the exact message when the binary is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hype-piper-"));
    try {
      const voices = join(dir, "voices");
      const tts = piperTts({ piperPath: join(dir, "no-such-piper"), voicesDir: voices });
      const err = await tts.synthesize("hola", "es", join(dir, "o.wav")).catch((e) => e);
      expect(err).toBeInstanceOf(PermanentJobError);
      expect(err.message).toBe("Dubbing is not available on this server (Piper TTS missing)");
      expect(PIPER_MISSING).toBe(err.message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("fails permanently when the voice model is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hype-piper-"));
    try {
      const tts = piperTts({ piperPath: process.execPath, voicesDir: dir });
      await expect(tts.synthesize("hola", "es", join(dir, "o.wav"))).rejects.toThrow(PIPER_MISSING);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- API + job

let ctx: Awaited<ReturnType<typeof setup>>;
let cookie: string;
let clipId: string;
let episodeId: string;

const captions: TranscriptSegment[] = [
  { start: 0, end: 10, text: "Hello everyone" },
  { start: 10, end: 20, text: "Today we talk about Hype" },
  { start: 20, end: 30, text: "Thanks for listening" },
];

async function seed(language: string | null = "English") {
  const podcastId = (await ctx.app.inject({ method: "POST", url: "/podcasts", headers: { cookie }, payload: { feedUrl: FEED_URL } })).json().podcast.id;
  episodeId = (await ctx.app.inject({ method: "GET", url: `/podcasts/${podcastId}/episodes` })).json().episodes[0].id;
  await ctx.db.insert(transcripts).values({ episodeId, language, text: "x", segments: [], model: "m" });
  const [clip] = await ctx.db
    .insert(clips)
    .values({ episodeId, startSec: 100, endSec: 130, title: "Original title", summary: "Original summary", topics: ["t"], score: 1, audioKey: "00000000-0000-4000-8000-000000000001.mp3", captions })
    .returning();
  clipId = clip.id;
}

function fakeLlm(opts: { count?: (n: number) => number } = {}): Llm & { calls: { system: string; user: string }[] } {
  const calls: { system: string; user: string }[] = [];
  return {
    model: "fake",
    calls,
    async complete(p) {
      calls.push(p);
      const input = JSON.parse(p.user) as { targetLanguage: string; segments: { text: string }[] };
      const n = opts.count ? opts.count(input.segments.length) : input.segments.length;
      return JSON.stringify({
        title: `[${input.targetLanguage}] title`,
        summary: `[${input.targetLanguage}] summary`,
        segments: Array.from({ length: n }, (_, i) => `[${input.targetLanguage}] seg ${i}`),
      });
    },
  };
}

/** Fake TTS + audio utils: no Piper, no ffmpeg. `durations[i]` is the length of the i-th synthesized segment. */
function fakeDeps(over: Partial<DubDeps> & { durations?: number[] } = {}) {
  const synthesized: { text: string; lang: string }[] = [];
  const lengths = new Map<string, number>();
  const assembled: { segments: { tempo: number; padBefore: number }[]; totalDuration: number }[] = [];
  const durations = over.durations ?? [4, 15, 10];
  const deps: DubDeps = {
    llm: fakeLlm(),
    tts: {
      voice: (lang) => `voice-${lang}`,
      async synthesize(text, lang, outWav) {
        writeFileSync(outWav, "wav");
        lengths.set(outWav, durations[synthesized.length]);
        synthesized.push({ text, lang });
      },
    },
    storage: ctx.storage,
    audio: {
      probeDuration: async (p) => lengths.get(p) ?? 0,
      async assemble(opts) {
        assembled.push({ segments: opts.segments, totalDuration: opts.totalDuration });
        writeFileSync(opts.dest, "mp3");
      },
    },
    ...over,
  };
  return { deps, synthesized, assembled };
}

const dubRows = () => ctx.db.select().from(clipDubs);
const post = (language: unknown, c = cookie, id = clipId) =>
  ctx.app.inject({ method: "POST", url: `/clips/${id}/dub`, headers: c ? { cookie: c } : {}, payload: { language } });

beforeEach(async () => {
  ctx = await setup();
  ({ cookie } = await registerUser(ctx.app));
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.client.close();
});

describe("POST /clips/:id/dub", () => {
  it("requires a session", async () => {
    await seed();
    expect((await post("es", "")).statusCode).toBe(401);
    expect(await findByKey(ctx.db as never, dubKey(clipId, "es"))).toBeNull();
  });
  it("404s for an unknown or malformed clip", async () => {
    await seed();
    const res = await post("es", cookie, "11111111-1111-4111-8111-111111111111");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Clip not found" });
    expect((await post("es", cookie, "nope")).statusCode).toBe(404);
  });
  it("rejects an invalid target language", async () => {
    await seed();
    const res = await post("fr");
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Invalid input" });
  });
  it("rejects dubbing into the source language (400) and creates no job", async () => {
    await seed("English");
    const res = await post("en");
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "This clip is already in English" });
    expect(await findByKey(ctx.db as never, dubKey(clipId, "en"))).toBeNull();
  });
  it("rejects clips whose language is neither English nor Spanish (422)", async () => {
    await seed("French");
    const res = await post("es");
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: "Dubbing supports English and Spanish clips only" });
  });
  it("queues the job (202) and is idempotent", async () => {
    await seed("English");
    const res = await post("es");
    expect(res.statusCode).toBe(202);
    expect(res.json().job).toMatchObject({ status: "queued", attempts: 0, error: null });
    const again = await post("es");
    expect(again.statusCode).toBe(202);
    const n = await ctx.client.query<{ n: number }>(`select count(*)::int as n from jobs where key = '${dubKey(clipId, "es")}'`);
    expect(n.rows[0].n).toBe(1);
  });
  it("is rate limited like other writes", async () => {
    await ctx.app.close();
    await ctx.client.close();
    ctx = await setup({ rateLimit: { write: 2 } });
    ({ cookie } = await registerUser(ctx.app));
    await seed("English");
    expect((await post("es")).statusCode).toBe(202);
    expect((await post("es")).statusCode).toBe(202);
    const res = await post("es");
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: "Too many requests" });
  });
  it("accepts Spanish clips dubbed into English", async () => {
    await seed("Spanish");
    expect((await post("en")).statusCode).toBe(202);
    expect((await post("es")).statusCode).toBe(400);
  });
});

describe("dub job", () => {
  it("stores a dub with translated captions timed to the dubbed audio", async () => {
    await seed("English");
    await post("es");
    const { deps, synthesized, assembled } = fakeDeps();
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(deps) }, silent)).toBe("done");

    expect(synthesized.map((s) => s.lang)).toEqual(["es", "es", "es"]);
    expect(synthesized[0].text).toBe("[Spanish] seg 0");
    const [dub] = await dubRows();
    expect(dub).toMatchObject({ clipId, language: "es", title: "[Spanish] title", summary: "[Spanish] summary", voice: "voice-es" });
    // 4 s fits; 15 s in a 10 s slot -> 1.5x -> 10 s; 10 s fits.
    expect(dub.captions).toEqual([
      { start: 0, end: 4, text: "[Spanish] seg 0" },
      { start: 10, end: 20, text: "[Spanish] seg 1" },
      { start: 20, end: 30, text: "[Spanish] seg 2" },
    ]);
    expect(assembled[0].segments.map((s) => s.tempo)).toEqual([1, 1.5, 1]);
    expect(assembled[0].totalDuration).toBe(30);
    expect(await ctx.storage.size(dub.audioKey)).toBe(3);
    // The original clip is untouched.
    const [clip] = await ctx.db.select().from(clips);
    expect(clip.title).toBe("Original title");
    expect(clip.captions).toEqual(captions);
  });

  it("makes ONE LLM call with title, summary and per-segment time budgets", async () => {
    await seed("English");
    await post("es");
    const llm = fakeLlm();
    await runOnce(ctx.db as never, { [DUB]: dubHandler(fakeDeps({ llm }).deps) }, silent);
    expect(llm.calls).toHaveLength(1);
    const input = JSON.parse(llm.calls[0].user);
    expect(input).toMatchObject({ sourceLanguage: "English", targetLanguage: "Spanish", title: "Original title", summary: "Original summary" });
    expect(input.segments).toEqual([
      { text: "Hello everyone", seconds: 10 },
      { text: "Today we talk about Hype", seconds: 10 },
      { text: "Thanks for listening", seconds: 10 },
    ]);
    expect(llm.calls[0].system).toMatch(/names/i);
  });

  it("retries when the LLM returns the wrong number of segments, storing nothing", async () => {
    await seed("English");
    await post("es");
    const { deps, synthesized } = fakeDeps({ llm: fakeLlm({ count: (n) => n - 1 }) });
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(deps) }, silent)).toBe("retry");
    const job = await findByKey(ctx.db as never, dubKey(clipId, "es"));
    expect(job).toMatchObject({ status: "queued" });
    expect(job?.lastError).toContain("2 segments instead of 3");
    expect(synthesized).toHaveLength(0);
    expect(await dubRows()).toHaveLength(0);
  });

  it("fails with the exact message when Piper is missing", async () => {
    await seed("English");
    await post("es");
    const { deps } = fakeDeps({
      tts: {
        voice: () => "v",
        synthesize: async () => {
          throw new PermanentJobError(PIPER_MISSING);
        },
      },
    });
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(deps) }, silent)).toBe("failed");
    const res = await ctx.app.inject({ method: "GET", url: `/clips/${clipId}/dubs` });
    expect(res.json()).toEqual([
      { language: "es", status: "failed", progress: null, error: "Dubbing is not available on this server (Piper TTS missing)", title: null, summary: null, captions: null, audioUrl: null },
    ]);
    expect(await dubRows()).toHaveLength(0);
  });

  it("re-dubbing replaces the dub and deletes the old media", async () => {
    await seed("English");
    await post("es");
    await runOnce(ctx.db as never, { [DUB]: dubHandler(fakeDeps().deps) }, silent);
    const [first] = await dubRows();

    await ctx.client.query(`update jobs set status = 'queued', attempts = 0 where key = '${dubKey(clipId, "es")}'`);
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(fakeDeps().deps) }, silent)).toBe("done");
    const rows = await dubRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].audioKey).not.toBe(first.audioKey);
    expect(rows[0].id).not.toBe(first.id);
    expect(await ctx.storage.size(first.audioKey)).toBeNull();
    expect(await ctx.storage.size(rows[0].audioKey)).toBe(3);
  });

  it("removes synthesized media when saving fails", async () => {
    await seed("English");
    await post("es");
    const saved: string[] = [];
    const { deps } = fakeDeps();
    deps.storage = {
      ...ctx.storage,
      save: async (k, p) => {
        await ctx.storage.save(k, p);
        saved.push(k);
        throw new Error("disk full");
      },
    };
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(deps) }, silent)).toBe("retry");
    expect(await ctx.storage.size(saved[0])).toBeNull();
  });

  it("fails permanently if the clip was deleted or already in the target language", async () => {
    await seed("English");
    await post("es");
    await ctx.db.update(transcripts).set({ language: "Spanish" });
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(fakeDeps().deps) }, silent)).toBe("failed");
    await post("en"); // now Spanish -> English is valid
    await ctx.db.delete(clips);
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(fakeDeps().deps) }, silent)).toBe("failed");
  });

  it("mixes the original audio when configured", async () => {
    await seed("English");
    await post("es");
    await ctx.storage.save("00000000-0000-4000-8000-000000000001.mp3", (() => {
      const d = mkdtempSync(join(tmpdir(), "hype-orig-"));
      const p = join(d, "o.mp3");
      writeFileSync(p, "orig");
      return p;
    })());
    let original: { path: string; volume: number } | undefined;
    const base = fakeDeps();
    base.deps.duckOriginal = { volume: 0.1 };
    const assemble = base.deps.audio.assemble;
    base.deps.audio.assemble = async (o) => {
      original = o.original;
      expect(existsSync(o.original!.path)).toBe(true);
      await assemble(o);
    };
    expect(await runOnce(ctx.db as never, { [DUB]: dubHandler(base.deps) }, silent)).toBe("done");
    expect(original?.volume).toBe(0.1);
  });
});

describe("GET /clips/:id/dubs and exposure", () => {
  async function runDub(lang: "es" | "en" = "es") {
    await post(lang);
    await runOnce(ctx.db as never, { [DUB]: dubHandler(fakeDeps().deps) }, silent);
  }

  it("is empty before any dub, and 404s for unknown clips", async () => {
    await seed("English");
    expect((await ctx.app.inject({ method: "GET", url: `/clips/${clipId}/dubs` })).json()).toEqual([]);
    const res = await ctx.app.inject({ method: "GET", url: "/clips/11111111-1111-4111-8111-111111111111/dubs" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Clip not found" });
  });

  it("returns job state while queued", async () => {
    await seed("English");
    await post("es");
    const [item] = (await ctx.app.inject({ method: "GET", url: `/clips/${clipId}/dubs` })).json();
    expect(item).toEqual({ language: "es", status: "queued", progress: null, error: null, title: null, summary: null, captions: null, audioUrl: null });
  });

  it("returns the finished dub with translated text and audioUrl", async () => {
    await seed("English");
    await runDub();
    const [item] = (await ctx.app.inject({ method: "GET", url: `/clips/${clipId}/dubs` })).json();
    const [row] = await dubRows();
    expect(item).toEqual({
      language: "es",
      status: "done",
      progress: null,
      error: null,
      title: "[Spanish] title",
      summary: "[Spanish] summary",
      captions: row.captions,
      audioUrl: `/media/${row.audioKey}`,
    });
    expect((await ctx.app.inject({ method: "GET", url: `/media/${row.audioKey}` })).statusCode).toBe(200);
  });

  it("GET /clips/:id lists available dubs (language + audioUrl only)", async () => {
    await seed("English");
    expect((await ctx.app.inject({ method: "GET", url: `/clips/${clipId}` })).json().clip.dubs).toEqual([]);
    await runDub();
    const [row] = await dubRows();
    const body = (await ctx.app.inject({ method: "GET", url: `/clips/${clipId}` })).json();
    expect(body.clip.dubs).toEqual([{ language: "es", audioUrl: `/media/${row.audioKey}` }]);
    expect(body.clip.language).toBe("en");
    expect(body.clip.audioUrl).toBe("/media/00000000-0000-4000-8000-000000000001.mp3");
  });

  it("feed and search items include dub languages", async () => {
    await seed("English");
    const feed0 = (await ctx.app.inject({ method: "GET", url: "/feed" })).json();
    expect(feed0.clips[0].dubs).toEqual([]);
    expect(feed0.clips[0].language).toBe("en");
    await runDub();
    const [row] = await dubRows();
    const feed = (await ctx.app.inject({ method: "GET", url: "/feed" })).json();
    expect(feed.clips[0].dubs).toEqual([{ language: "es", audioUrl: `/media/${row.audioKey}` }]);
    expect(feed.clips[0].language).toBe("en");
    const search = (await ctx.app.inject({ method: "GET", url: "/search?q=original" })).json();
    expect(search.clips[0].dubs).toEqual([{ language: "es", audioUrl: `/media/${row.audioKey}` }]);
  });

  it("deleting the clip cascades to its dubs", async () => {
    await seed("English");
    await runDub();
    await ctx.db.delete(clips);
    expect(await dubRows()).toHaveLength(0);
  });
});

void episodes;

describe("configuration", () => {
  it("reads Piper settings with defaults", async () => {
    const { loadConfig } = await import("../src/config.js");
    expect(loadConfig({}).piperPath).toBe("piper");
    expect(loadConfig({}).dubDuckOriginal).toBe(true);
    const c = loadConfig({ PIPER_PATH: "/opt/piper/piper", PIPER_VOICES_DIR: "/opt/piper/voices", DUB_DUCK_ORIGINAL: "false" });
    expect(c).toMatchObject({ piperPath: "/opt/piper/piper", piperVoicesDir: "/opt/piper/voices", dubDuckOriginal: false });
  });
  it("registers the dub handler, failing fast without an LLM key", async () => {
    const { loadConfig } = await import("../src/config.js");
    const { createHandlers } = await import("../src/transcription/setup.js");
    expect(createHandlers(loadConfig({ LLM_API_KEY: "k" })).dub).toBeTypeOf("function");
    const handlers = createHandlers(loadConfig({}));
    expect(() => handlers.dub({} as never)).toThrow("Dubbing is not configured: set LLM_API_KEY");
  });
});
