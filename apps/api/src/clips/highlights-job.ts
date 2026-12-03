import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { clips, episodes, transcripts } from "../db/schema.js";
import type { Db } from "../db/client.js";
import { enqueue } from "../queue/queue.js";
import { PermanentJobError, type JobHandler } from "../queue/worker.js";
import { buildTranscriptPrompt, llmOutputSchema, rebaseCaptions, selectHighlights, SYSTEM_PROMPT } from "./highlights.js";
import type { Llm } from "./llm.js";
import type { DownloadYouTube } from "../lib/youtube.js";
import { downloadSource } from "../transcription/audio.js";
import { newMediaKey, type Storage } from "./storage.js";

export const HIGHLIGHTS = "highlights";
export const highlightsKey = (episodeId: string) => `${HIGHLIGHTS}:${episodeId}`;

export function enqueueHighlights(db: Db, episodeId: string) {
  return enqueue(db, { type: HIGHLIGHTS, key: highlightsKey(episodeId), payload: { episodeId } });
}

export interface HighlightsDeps {
  llm: Llm;
  download: (url: string, dest: string) => Promise<void>;
  /** Used instead of `download` when the episode audio URL is a YouTube watch URL. */
  downloadYouTube?: DownloadYouTube;
  cut: (input: string, startSec: number, endSec: number, dest: string) => Promise<void>;
  storage: Storage;
}

export function highlightsHandler(deps: HighlightsDeps): JobHandler {
  return async ({ db, job, progress }) => {
    const episodeId = String(job.payload.episodeId);
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId)).limit(1);
    if (!episode) throw new PermanentJobError("Episode no longer exists");
    const [transcript] = await db.select().from(transcripts).where(eq(transcripts.episodeId, episodeId)).limit(1);
    if (!transcript) throw new PermanentJobError("Episode has no transcript");

    await progress("finding highlights");
    const raw = await deps.llm.complete({ system: SYSTEM_PROMPT, user: buildTranscriptPrompt(transcript.segments) });
    const parsed = parseLlmOutput(raw);
    // Invalid or empty JSON from the model is a transient failure: a retry usually produces a valid answer.
    const highlights = selectHighlights(parsed, transcript.segments);

    const rows: (typeof clips.$inferInsert)[] = [];
    const savedKeys: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), "hype-"));
    try {
      if (highlights.length > 0) {
        await progress("downloading");
        const source = join(dir, "source");
        await downloadSource(deps, episode.audioUrl, source);
        for (const [i, h] of highlights.entries()) {
          await progress(`cutting ${i + 1}/${highlights.length}`);
          const out = join(dir, `clip-${i}.mp3`);
          await deps.cut(source, h.start, h.end, out);
          const audioKey = newMediaKey();
          await deps.storage.save(audioKey, out);
          savedKeys.push(audioKey);
          rows.push({
            episodeId,
            startSec: h.start,
            endSec: h.end,
            title: h.title,
            summary: h.summary,
            topics: h.topics,
            score: h.score,
            audioKey,
            captions: rebaseCaptions(transcript.segments, h.start, h.end),
          });
        }
      }

      const oldKeys = await db.transaction(async (tx) => {
        const old = await tx.delete(clips).where(eq(clips.episodeId, episodeId)).returning({ audioKey: clips.audioKey });
        if (rows.length > 0) await tx.insert(clips).values(rows);
        return old.map((o) => o.audioKey);
      });
      await Promise.all(oldKeys.map((k) => deps.storage.remove(k).catch(() => {})));
    } catch (err) {
      await Promise.all(savedKeys.map((k) => deps.storage.remove(k).catch(() => {})));
      throw err;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

function parseLlmOutput(raw: string) {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("LLM returned invalid JSON");
  }
  const result = llmOutputSchema.safeParse(json);
  if (!result.success) throw new Error(`LLM returned JSON that does not match the expected shape: ${result.error.issues[0]?.message ?? "invalid"}`);
  return result.data.highlights;
}
