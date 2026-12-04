import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { and, eq } from "drizzle-orm";
import { clipDubs, clips, episodes, transcripts, type TranscriptSegment } from "../db/schema.js";
import type { Db } from "../db/client.js";
import type { Llm } from "../clips/llm.js";
import { newMediaKey, type Storage } from "../clips/storage.js";
import { enqueue } from "../queue/queue.js";
import { PermanentJobError, type JobHandler } from "../queue/worker.js";
import { alignSegments } from "./align.js";
import type { AssembleOptions } from "./audio.js";
import { normalizeLanguage, type DubLanguage } from "./lang.js";
import type { Tts } from "./piper.js";
import { translateClip } from "./translate.js";

export const DUB = "dub";
export const dubKey = (clipId: string, lang: DubLanguage) => `${DUB}:${clipId}:${lang}`;

export function enqueueDub(db: Db, clipId: string, language: DubLanguage) {
  return enqueue(db, { type: DUB, key: dubKey(clipId, language), payload: { clipId, language } });
}

export interface DubDeps {
  llm: Llm;
  tts: Tts;
  storage: Storage;
  audio: {
    probeDuration: (path: string) => Promise<number>;
    assemble: (opts: AssembleOptions) => Promise<void>;
  };
  /** Duck the original audio under the voice at this volume (e.g. 0.1); off when absent. */
  duckOriginal?: { volume: number } | null;
}

export function dubHandler(deps: DubDeps): JobHandler {
  return async ({ db, job, progress }) => {
    const clipId = String(job.payload.clipId);
    const target = job.payload.language as DubLanguage;
    if (target !== "es" && target !== "en") throw new PermanentJobError("Unsupported dub language");

    const [row] = await db
      .select({ clip: clips, language: transcripts.language })
      .from(clips)
      .innerJoin(episodes, eq(clips.episodeId, episodes.id))
      .leftJoin(transcripts, eq(transcripts.episodeId, episodes.id))
      .where(eq(clips.id, clipId))
      .limit(1);
    if (!row) throw new PermanentJobError("Clip no longer exists");
    const { clip } = row;
    const source = normalizeLanguage(row.language);
    if (!source) throw new PermanentJobError("Dubbing supports English and Spanish clips only");
    if (source === target) throw new PermanentJobError("The clip is already in the target language");
    if (clip.captions.length === 0) throw new PermanentJobError("The clip has no captions to dub");

    await progress("translating");
    // Invalid output / wrong segment count is a retryable error (see parseTranslation).
    const translation = await translateClip(deps.llm, { title: clip.title, summary: clip.summary, captions: clip.captions, from: source, to: target });

    const dir = await mkdtemp(join(tmpdir(), "hype-dub-"));
    let audioKey: string | null = null;
    try {
      // Segment by segment: one Piper process at a time keeps memory low on small VMs.
      const wavs: string[] = [];
      const durations: number[] = [];
      for (const [i, text] of translation.segments.entries()) {
        await progress(`synthesizing ${i + 1}/${translation.segments.length}`);
        const wav = join(dir, `tts-${i}.wav`);
        await deps.tts.synthesize(text, target, wav);
        wavs.push(wav);
        durations.push(await deps.audio.probeDuration(wav));
      }

      const plan = alignSegments(clip.captions, durations, { minDuration: clip.endSec - clip.startSec });
      let original: AssembleOptions["original"];
      if (deps.duckOriginal) {
        const path = join(dir, "original.mp3");
        await pipeline(deps.storage.read(clip.audioKey), createWriteStream(path));
        original = { path, volume: deps.duckOriginal.volume };
      }
      await progress("mixing audio");
      const out = join(dir, "dub.mp3");
      await deps.audio.assemble({
        segments: plan.segments.map((s, i) => ({ wav: wavs[i], tempo: s.tempo, padBefore: s.padBefore })),
        totalDuration: plan.totalDuration,
        dest: out,
        original,
      });
      audioKey = newMediaKey();
      await deps.storage.save(audioKey, out);

      const captions: TranscriptSegment[] = plan.segments.map((s, i) => ({ start: s.start, end: s.end, text: translation.segments[i] }));
      const newKey = audioKey;
      const oldKeys = await db.transaction(async (tx) => {
        const old = await tx
          .delete(clipDubs)
          .where(and(eq(clipDubs.clipId, clipId), eq(clipDubs.language, target)))
          .returning({ audioKey: clipDubs.audioKey });
        await tx.insert(clipDubs).values({
          clipId,
          language: target,
          title: translation.title,
          summary: translation.summary,
          captions,
          audioKey: newKey,
          voice: deps.tts.voice(target),
        });
        return old.map((o) => o.audioKey);
      });
      await Promise.all(oldKeys.map((k) => deps.storage.remove(k).catch(() => {})));
    } catch (err) {
      if (audioKey) await deps.storage.remove(audioKey).catch(() => {});
      throw err;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
