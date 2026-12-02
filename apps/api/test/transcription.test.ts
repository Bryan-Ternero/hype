import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findByKey } from "../src/queue/queue.js";
import { runOnce } from "../src/queue/worker.js";
import { probeDuration, splitAudio } from "../src/transcription/audio.js";
import { mergeChunks, TRANSCRIBE, transcribeHandler, type TranscribeDeps } from "../src/transcription/transcribe-job.js";
import { FEED_URL, registerUser, setup } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>>;
let cookie: string;
let episodeId: string;
let podcastId: string;

beforeEach(async () => {
  ctx = await setup();
  ({ cookie } = await registerUser(ctx.app));
  podcastId = (await ctx.app.inject({ method: "POST", url: "/podcasts", headers: { cookie }, payload: { feedUrl: FEED_URL } })).json().podcast.id;
  const eps = await ctx.app.inject({ method: "GET", url: `/podcasts/${podcastId}/episodes` });
  episodeId = eps.json().episodes[0].id;
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.client.close();
});

const silent = { info: () => {}, error: () => {} };

/** Fake pipeline: two 600 s chunks, each with one segment at 1-3 s. */
function fakeDeps(overrides: Partial<TranscribeDeps> = {}): TranscribeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    download: async (url) => void calls.push(`download ${url}`),
    split: async (_input, dir) => [
      { path: join(dir, "chunk-0000.mp3"), offsetSec: 0 },
      { path: join(dir, "chunk-0001.mp3"), offsetSec: 600 },
    ],
    duration: async () => 120,
    transcriber: {
      model: "fake-whisper",
      transcribe: async (path) => {
        calls.push(`transcribe ${path.slice(-14)}`);
        return { language: "english", segments: [{ start: 1, end: 3, text: `hello from ${path.slice(-8, -4)}` }] };
      },
    },
    ...overrides,
  };
}

const transcribe = () => ctx.app.inject({ method: "POST", url: `/episodes/${episodeId}/transcribe`, headers: { cookie } });
const getTranscript = () => ctx.app.inject({ method: "GET", url: `/episodes/${episodeId}/transcript` });

describe("transcription API", () => {
  it("requires auth and an existing episode", async () => {
    expect((await ctx.app.inject({ method: "POST", url: `/episodes/${episodeId}/transcribe` })).statusCode).toBe(401);
    const missing = await ctx.app.inject({ method: "POST", url: "/episodes/00000000-0000-0000-0000-000000000000/transcribe", headers: { cookie } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "Episode not found" });
    expect((await ctx.client.query("select * from jobs")).rows).toHaveLength(0);
  });

  it("queues one job per episode and reports status", async () => {
    expect((await getTranscript()).json()).toEqual({ job: { status: "none", progress: null, attempts: 0, error: null }, transcript: null });
    const first = await transcribe();
    expect(first.statusCode).toBe(202);
    expect(first.json().job.status).toBe("queued");
    await transcribe();
    expect((await ctx.client.query("select * from jobs")).rows).toHaveLength(1);
    const list = await ctx.app.inject({ method: "GET", url: `/podcasts/${podcastId}/episodes` });
    expect(list.json().episodes.map((e: { transcriptStatus: string }) => e.transcriptStatus)).toEqual(["queued", "none"]);
  });
});

describe("transcribe job", () => {
  it("downloads, transcribes each chunk and stores segments shifted to episode time", async () => {
    await transcribe();
    const deps = fakeDeps();
    expect(await runOnce(ctx.db, { [TRANSCRIBE]: transcribeHandler(deps) }, silent)).toBe("done");
    expect(deps.calls).toEqual(["download https://cdn.example.com/ep2.mp3", "transcribe chunk-0000.mp3", "transcribe chunk-0001.mp3"]);

    const body = (await getTranscript()).json();
    expect(body.job).toMatchObject({ status: "done", error: null });
    expect(body.transcript).toMatchObject({
      language: "english",
      model: "fake-whisper",
      audioSeconds: 720,
      text: "hello from 0000 hello from 0001",
      segments: [
        { start: 1, end: 3, text: "hello from 0000" },
        { start: 601, end: 603, text: "hello from 0001" },
      ],
    });
    // The handler also indexes each segment for full-text search.
    const found = (await ctx.app.inject({ method: "GET", url: "/search?q=0001" })).json();
    expect(found.moments).toMatchObject([{ episodeId, start: 601 }]);
  });

  it("keeps the failure visible to the user after retries are exhausted", async () => {
    await transcribe();
    await ctx.client.query("update jobs set max_attempts = 1");
    const deps = fakeDeps({ download: async () => { throw new Error("Audio download failed (HTTP 503)"); } });
    expect(await runOnce(ctx.db, { [TRANSCRIBE]: transcribeHandler(deps) }, silent)).toBe("failed");
    const body = (await getTranscript()).json();
    expect(body).toEqual({ job: { status: "failed", progress: null, attempts: 1, error: "Audio download failed (HTTP 503)" }, transcript: null });
    // Asking again resets the failed job.
    expect((await transcribe()).json().job.status).toBe("queued");
    expect((await findByKey(ctx.db, `transcribe:${episodeId}`))?.attempts).toBe(0);
  });
});

describe("audio helpers", () => {
  it("mergeChunks drops empty segments and offsets timestamps", () => {
    expect(
      mergeChunks([
        { offsetSec: 0, segments: [{ start: 0, end: 1.234, text: "a" }, { start: 1, end: 2, text: "" }] },
        { offsetSec: 600.5, segments: [{ start: 0.1, end: 1, text: "b" }] },
      ]),
    ).toEqual([
      { start: 0, end: 1.23, text: "a" },
      { start: 600.6, end: 601.5, text: "b" },
    ]);
  });

  it("splitAudio re-encodes and splits real audio with ffmpeg", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hype-test-"));
    try {
      const src = join(dir, "tone.wav");
      execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=25", src]);
      const chunks = await splitAudio(src, dir, 10);
      expect(chunks).toHaveLength(3);
      expect(chunks[0].offsetSec).toBe(0);
      expect(chunks[1].offsetSec).toBeCloseTo(10, 0);
      expect(chunks[2].offsetSec).toBeCloseTo(20, 0);
      expect(await probeDuration(chunks[2].path)).toBeCloseTo(5, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("splitAudio fails permanently on non-audio input", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hype-test-"));
    try {
      writeFileSync(join(dir, "bad"), "not audio");
      await expect(splitAudio(join(dir, "bad"), dir)).rejects.toThrow(/ffmpeg could not decode/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
