import { and, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { clips, episodes, podcasts, saves } from "../db/schema.js";
import { withDubs } from "../dubs/views.js";
import { clipView } from "../routes/clips.js";

export const feedQuery = z.object({
  mode: z.enum(["latest", "following"]).default("latest"),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** Fields shared by every clip listing (feed, saved, search). Raw SQL qualifies names, so it works in any join order. */
export function feedFields(viewerId: string | null) {
  return {
    clip: clips,
    episodeTitle: episodes.title,
    episodeAudioUrl: episodes.audioUrl,
    podcastId: podcasts.id,
    podcastTitle: podcasts.title,
    podcastImageUrl: podcasts.imageUrl,
    likeCount: sql<number>`(select count(*)::int from "likes" where "likes"."clip_id" = "clips"."id")`,
    liked: viewerId
      ? sql<boolean>`exists (select 1 from "likes" where "likes"."clip_id" = "clips"."id" and "likes"."user_id" = ${viewerId})`
      : sql<boolean>`false`,
    saved: viewerId
      ? sql<boolean>`exists (select 1 from "saves" where "saves"."clip_id" = "clips"."id" and "saves"."user_id" = ${viewerId})`
      : sql<boolean>`false`,
  };
}

type FeedRow = {
  clip: typeof clips.$inferSelect;
  episodeTitle: string;
  episodeAudioUrl: string;
  podcastId: string;
  podcastTitle: string;
  podcastImageUrl: string | null;
  likeCount: number;
  liked: boolean;
  saved: boolean;
};

export function feedItem(r: FeedRow) {
  return {
    ...clipView(r.clip),
    likeCount: r.likeCount,
    liked: r.liked,
    saved: r.saved,
    episode: { id: r.clip.episodeId, title: r.episodeTitle, audioUrl: r.episodeAudioUrl },
    podcast: { id: r.podcastId, title: r.podcastTitle, imageUrl: r.podcastImageUrl },
  };
}

// Timestamps travel as Postgres text (microsecond precision; a JS Date would truncate to ms and break paging).
const TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;
const encodeCursor = (ts: string, id: string) => Buffer.from(`${ts}|${id}`).toString("base64url");

/** Returns null for anything that was not produced by `encodeCursor`. */
export function decodeCursor(cursor: string): { ts: string; id: string } | null {
  const [ts, id, extra] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (extra !== undefined || !ts || !id || !TS.test(ts) || !z.uuid().safeParse(id).success) return null;
  return { ts, id };
}

export type FeedSource = "latest" | "following" | "saved";

/**
 * One page of clips, keyset-paginated on (sort timestamp, clip id) descending.
 * "saved" sorts by when the viewer saved the clip; the others by clip creation time.
 */
export async function feedPage(
  db: Db,
  opts: { source: FeedSource; viewerId: string | null; cursor: { ts: string; id: string } | null; limit: number },
) {
  const { source, viewerId, limit } = opts;
  const keyTs = source === "saved" ? sql`"saves"."created_at"` : sql`"clips"."created_at"`;
  const conditions: SQL[] = [];
  if (opts.cursor) conditions.push(sql`(${keyTs}, "clips"."id") < (${opts.cursor.ts}::timestamptz, ${opts.cursor.id}::uuid)`);
  if (source === "following") {
    conditions.push(sql`"podcasts"."id" in (select "podcast_id" from "follows" where "user_id" = ${viewerId})`);
  }
  let query = db
    .select({ ...feedFields(viewerId), keyTs: sql<string>`${keyTs}::text` })
    .from(clips)
    .innerJoin(episodes, eq(clips.episodeId, episodes.id))
    .innerJoin(podcasts, eq(episodes.podcastId, podcasts.id))
    .$dynamic();
  if (source === "saved") query = query.innerJoin(saves, and(eq(saves.clipId, clips.id), eq(saves.userId, viewerId ?? ""))!);
  const rows = await query
    .where(and(...conditions))
    .orderBy(sql`${keyTs} desc`, sql`"clips"."id" desc`)
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    clips: await withDubs(db, page.map(feedItem)),
    nextCursor: rows.length > limit && last ? encodeCursor(last.keyTs, last.clip.id) : null,
  };
}
