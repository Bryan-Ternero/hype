import { and, desc, eq, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { episodes, follows, jobs, podcasts, type JobStatus } from "../db/schema.js";
import { FeedError } from "../lib/rss.js";

const importBody = z.object({
  feedUrl: z
    .url({ protocol: /^https?$/ })
    .max(2048),
});
const idParams = z.object({ id: z.uuid() });
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const podcastRoutes: FastifyPluginAsync = async (app) => {
  app.post("/", { preHandler: app.requireUser, config: { rateLimit: app.routeLimit("write") } }, async (req, reply) => {
    const parsed = importBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid input" });
    const { feedUrl } = parsed.data;

    let feed;
    try {
      feed = await app.fetchFeed(feedUrl);
    } catch (err) {
      if (err instanceof FeedError) return reply.code(422).send({ error: "Could not read RSS feed" });
      throw err;
    }

    const result = await app.db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.feedUrl, feedUrl)).limit(1);
      const values = {
        title: feed.title,
        description: feed.description,
        author: feed.author,
        imageUrl: feed.imageUrl,
        siteUrl: feed.siteUrl,
      };
      const [podcast] = await tx
        .insert(podcasts)
        .values({ feedUrl, importedBy: req.user.sub, ...values })
        .onConflictDoUpdate({ target: podcasts.feedUrl, set: { ...values, refreshedAt: new Date() } })
        .returning();
      // Chunked so huge feeds stay under Postgres' 65535 bind-parameter limit.
      for (let i = 0; i < feed.episodes.length; i += 500) {
        await tx
          .insert(episodes)
          .values(feed.episodes.slice(i, i + 500).map((e) => ({ ...e, podcastId: podcast.id })))
          .onConflictDoUpdate({
            target: [episodes.podcastId, episodes.guid],
            set: {
              title: sql`excluded.title`,
              description: sql`excluded.description`,
              audioUrl: sql`excluded.audio_url`,
              durationSec: sql`excluded.duration_sec`,
              publishedAt: sql`excluded.published_at`,
            },
          });
      }
      return { podcast, created: !existing };
    });

    return reply
      .code(result.created ? 201 : 200)
      .send({ podcast: result.podcast, episodesImported: feed.episodes.length });
  });

  app.get("/", async (req) => {
    const viewerId = await app.optionalUserId(req);
    const rows = await app.db
      .select({
        id: podcasts.id,
        title: podcasts.title,
        author: podcasts.author,
        imageUrl: podcasts.imageUrl,
        feedUrl: podcasts.feedUrl,
        episodeCount: sql<number>`count(${episodes.id})::int`,
        followerCount: sql<number>`(select count(*)::int from "follows" where "follows"."podcast_id" = "podcasts"."id")`,
        following: viewerId
          ? sql<boolean>`exists (select 1 from "follows" where "follows"."podcast_id" = "podcasts"."id" and "follows"."user_id" = ${viewerId})`
          : sql<boolean>`false`,
      })
      .from(podcasts)
      .leftJoin(episodes, eq(episodes.podcastId, podcasts.id))
      .groupBy(podcasts.id)
      .orderBy(desc(podcasts.createdAt));
    return { podcasts: rows };
  });

  const followState = async (podcastId: string, viewerId: string | null) => {
    const [{ n }] = await app.db.select({ n: sql<number>`count(*)::int` }).from(follows).where(eq(follows.podcastId, podcastId));
    let following = false;
    if (viewerId) {
      const [row] = await app.db
        .select({ userId: follows.userId })
        .from(follows)
        .where(and(eq(follows.podcastId, podcastId), eq(follows.userId, viewerId)))
        .limit(1);
      following = !!row;
    }
    return { followerCount: n, following };
  };

  const podcastExists = async (id: string) => {
    const params = idParams.safeParse({ id });
    if (!params.success) return null;
    const [row] = await app.db.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.id, params.data.id)).limit(1);
    return row?.id ?? null;
  };

  app.put<{ Params: { id: string } }>("/:id/follow", { preHandler: app.requireUser }, async (req, reply) => {
    const podcastId = await podcastExists(req.params.id);
    if (!podcastId) return reply.code(404).send({ error: "Podcast not found" });
    await app.db.insert(follows).values({ userId: req.user.sub, podcastId }).onConflictDoNothing();
    return followState(podcastId, req.user.sub);
  });

  app.delete<{ Params: { id: string } }>("/:id/follow", { preHandler: app.requireUser }, async (req, reply) => {
    const podcastId = await podcastExists(req.params.id);
    if (!podcastId) return reply.code(404).send({ error: "Podcast not found" });
    await app.db.delete(follows).where(and(eq(follows.userId, req.user.sub), eq(follows.podcastId, podcastId)));
    return followState(podcastId, req.user.sub);
  });

  app.get("/:id", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Podcast not found" });
    const [podcast] = await app.db.select().from(podcasts).where(eq(podcasts.id, params.data.id)).limit(1);
    if (!podcast) return reply.code(404).send({ error: "Podcast not found" });
    const { importedBy: _importedBy, ...publicPodcast } = podcast; // do not expose user ids publicly
    return { podcast: { ...publicPodcast, ...(await followState(podcast.id, await app.optionalUserId(req))) } };
  });

  app.get("/:id/episodes", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    const query = pageQuery.safeParse(req.query);
    if (!params.success) return reply.code(404).send({ error: "Podcast not found" });
    if (!query.success) return reply.code(400).send({ error: "Invalid input" });
    const { limit, offset } = query.data;
    const [podcast] = await app.db.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.id, params.data.id)).limit(1);
    if (!podcast) return reply.code(404).send({ error: "Podcast not found" });
    const rows = await app.db
      .select({
        id: episodes.id,
        podcastId: episodes.podcastId,
        guid: episodes.guid,
        title: episodes.title,
        description: episodes.description,
        audioUrl: episodes.audioUrl,
        durationSec: episodes.durationSec,
        publishedAt: episodes.publishedAt,
        createdAt: episodes.createdAt,
        transcriptStatus: sql<"none" | JobStatus>`coalesce(${jobs.status}, 'none')`,
      })
      .from(episodes)
      .leftJoin(jobs, eq(jobs.key, sql`'transcribe:' || ${episodes.id}::text`))
      .where(eq(episodes.podcastId, podcast.id))
      .orderBy(sql`${episodes.publishedAt} desc nulls last`, desc(episodes.createdAt))
      .limit(limit + 1)
      .offset(offset);
    const hasMore = rows.length > limit;
    return { episodes: rows.slice(0, limit), nextOffset: hasMore ? offset + limit : null };
  });
};
