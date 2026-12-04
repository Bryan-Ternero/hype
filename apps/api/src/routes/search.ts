import { eq, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { clips, episodes, podcasts, transcriptSegments } from "../db/schema.js";
import { withDubs } from "../dubs/views.js";
import { feedFields, feedItem } from "../lib/feed.js";

const searchQuery = z.object({
  q: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const searchRoutes: FastifyPluginAsync = async (app) => {
  // Full-text search (see README "Design decisions"): websearch_to_tsquery understands quotes ("exact phrase"),
  // `or` and `-exclude`, and never raises a syntax error on arbitrary user input.
  app.get("/search", async (req, reply) => {
    const parsed = searchQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid input" });
    const { q, limit } = parsed.data;
    const viewerId = await app.optionalUserId(req);
    const tsq = sql`websearch_to_tsquery('simple', ${q})`;

    const clipRows = await app.db
      .select(feedFields(viewerId))
      .from(clips)
      .innerJoin(episodes, eq(clips.episodeId, episodes.id))
      .innerJoin(podcasts, eq(episodes.podcastId, podcasts.id))
      .where(sql`"clips"."search" @@ ${tsq}`)
      .orderBy(sql`ts_rank("clips"."search", ${tsq}) desc`, sql`"clips"."created_at" desc`, sql`"clips"."id" desc`)
      .limit(limit);

    const momentRows = await app.db
      .select({
        episodeId: transcriptSegments.episodeId,
        episodeTitle: episodes.title,
        podcastId: podcasts.id,
        podcastTitle: podcasts.title,
        audioUrl: episodes.audioUrl,
        start: transcriptSegments.startSec,
        snippet: sql<string>`ts_headline('simple', "transcript_segments"."text", ${tsq}, 'StartSel=<mark>, StopSel=</mark>, MaxFragments=1, MaxWords=35, MinWords=12')`,
      })
      .from(transcriptSegments)
      .innerJoin(episodes, eq(transcriptSegments.episodeId, episodes.id))
      .innerJoin(podcasts, eq(episodes.podcastId, podcasts.id))
      .where(sql`"transcript_segments"."tsv" @@ ${tsq}`)
      .orderBy(
        sql`ts_rank("transcript_segments"."tsv", ${tsq}) desc`,
        transcriptSegments.episodeId,
        transcriptSegments.startSec,
      )
      .limit(limit);

    return { clips: await withDubs(app.db, clipRows.map(feedItem)), moments: momentRows };
  });
};
