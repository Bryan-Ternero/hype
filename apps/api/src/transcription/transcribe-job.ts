import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { enqueueHighlights } from "../clips/highlights-job.js";
import { episodes, type TranscriptSegment } from "../db/schema.js";
import type { Db } from "../db/client.js";
import { enqueue } from "../queue/queue.js";
import { PermanentJobError, type JobHandler } from "../queue/worker.js";
import type { DownloadYouTube } from "../lib/youtube.js";
import { downloadSource, type AudioChunk } from "./audio.js";
import { saveTranscript } from "./store.js";
import type { Transcriber } from "./transcriber.js";

export const TRANSCRIBE = "transcribe";
export const transcribeKey = (episodeId: string) => `${TRANSCRIBE}:${episodeId}`;

export function enqueueTranscription(db: Db, episodeId: string) {
  return enqueue(db, { type: TRANSCRIBE, key: transcribeKey(episodeId), payload: { episodeId } });
}

export interface TranscribeDeps {
  download: (url: string, dest: string) => Promise<void>;
  /** Used instead of `download` when the episode audio URL is a YouTube watch URL. */
  downloadYouTube?: DownloadYouTube;
  split: (input: string, outDir: string) => Promise<AudioChunk[]>;
  duration: (path: string) => Promise<number>;
  transcriber: Transcriber;
}

/** Shifts chunk-relative timestamps to episode time and merges the chunks. */
export function mergeChunks(parts: { offsetSec: number; segments: TranscriptSegment[] }[]): TranscriptSegment[] {
  return parts.flatMap(({ offsetSec, segments }) =>
    segments
      .filter((s) => s.text.length > 0)
      .map((s) => ({ start: round(s.start + offsetSec), end: round(s.end + offsetSec), text: s.text })),
  );
}
const round = (n: number) => Math.round(n * 100) / 100;

export function transcribeHandler(deps: TranscribeDeps): JobHandler {
  return async ({ db, job, progress }) => {
    const episodeId = String(job.payload.episodeId);
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId)).limit(1);
    if (!episode) throw new PermanentJobError("Episode no longer exists");

    const started = Date.now();
    const dir = await mkdtemp(join(tmpdir(), "hype-"));
    try {
      await progress("downloading");
      const source = join(dir, "source");
      await downloadSource(deps, episode.audioUrl, source);

      await progress("preparing audio");
      const chunks = await deps.split(source, dir);
      if (chunks.length === 0) throw new PermanentJobError("Audio has no content");

      const parts: { offsetSec: number; segments: TranscriptSegment[] }[] = [];
      let language: string | null = null;
      for (const [i, chunk] of chunks.entries()) {
        await progress(`transcribing ${i + 1}/${chunks.length}`);
        const result = await deps.transcriber.transcribe(chunk.path);
        language ??= result.language;
        parts.push({ offsetSec: chunk.offsetSec, segments: result.segments });
      }
      const last = chunks[chunks.length - 1];
      const audioSeconds = last.offsetSec + (await deps.duration(last.path));
      const segments = mergeChunks(parts);
      await saveTranscript(db, episodeId, {
        language,
        segments,
        model: deps.transcriber.model,
        audioSeconds,
        processingMs: Date.now() - started,
      });
      await progress("queueing highlights");
      await enqueueHighlights(db, episodeId);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
