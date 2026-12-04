import { eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { clipDubs, clips, transcripts, type DubLanguage } from "../db/schema.js";
import { normalizeLanguage } from "./lang.js";

export interface DubSummary {
  language: DubLanguage;
  audioUrl: string;
}

/** Available dubs per clip, light enough for feed payloads (language + audioUrl). */
export async function dubSummaries(db: Db, clipIds: string[]): Promise<Map<string, DubSummary[]>> {
  const map = new Map<string, DubSummary[]>(clipIds.map((id) => [id, []]));
  if (clipIds.length === 0) return map;
  const rows = await db
    .select({ clipId: clipDubs.clipId, language: clipDubs.language, audioKey: clipDubs.audioKey })
    .from(clipDubs)
    .where(inArray(clipDubs.clipId, clipIds))
    .orderBy(clipDubs.language);
  for (const r of rows) map.get(r.clipId)?.push({ language: r.language, audioUrl: `/media/${r.audioKey}` });
  return map;
}

/** Source language (en/es, null when unsupported or unknown) of each clip, from its episode transcript. */
async function sourceLanguages(db: Db, clipIds: string[]): Promise<Map<string, DubLanguage | null>> {
  const rows = await db
    .select({ id: clips.id, language: transcripts.language })
    .from(clips)
    .leftJoin(transcripts, eq(transcripts.episodeId, clips.episodeId))
    .where(inArray(clips.id, clipIds));
  return new Map(rows.map((r) => [r.id, normalizeLanguage(r.language)]));
}

/** Adds `language` (source) and `dubs` to every item that has a clip `id`. */
export async function withDubs<T extends { id: string }>(
  db: Db,
  items: T[],
): Promise<(T & { language: DubLanguage | null; dubs: DubSummary[] })[]> {
  if (items.length === 0) return [];
  const ids = items.map((i) => i.id);
  const [dubs, langs] = await Promise.all([dubSummaries(db, ids), sourceLanguages(db, ids)]);
  return items.map((i) => ({ ...i, language: langs.get(i.id) ?? null, dubs: dubs.get(i.id) ?? [] }));
}
