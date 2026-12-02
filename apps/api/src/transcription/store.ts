import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { transcriptSegments, transcripts, type TranscriptSegment } from "../db/schema.js";

export interface StoredTranscript {
  language: string | null;
  segments: TranscriptSegment[];
  model: string;
  audioSeconds: number | null;
  processingMs: number | null;
}

/**
 * Stores (or replaces) an episode transcript and its per-segment search rows in one transaction,
 * so the full-text index never disagrees with the transcript.
 */
export async function saveTranscript(db: Db, episodeId: string, t: StoredTranscript): Promise<void> {
  const row = { ...t, text: t.segments.map((s) => s.text).join(" ") };
  await db.transaction(async (tx) => {
    await tx
      .insert(transcripts)
      .values({ episodeId, ...row })
      .onConflictDoUpdate({ target: transcripts.episodeId, set: { ...row, createdAt: new Date() } });
    await tx.delete(transcriptSegments).where(eq(transcriptSegments.episodeId, episodeId));
    // Chunked to stay under Postgres' bind-parameter limit on very long episodes.
    for (let i = 0; i < t.segments.length; i += 1000) {
      await tx.insert(transcriptSegments).values(
        t.segments.slice(i, i + 1000).map((s, j) => ({ episodeId, idx: i + j, startSec: s.start, endSec: s.end, text: s.text })),
      );
    }
  });
}
