import { desc, eq, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { episodes, podcasts } from "../db/schema.js";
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
  app.post("/", { preHandler: app.requireUser }, async (req, reply) => {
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

  app.get("/", async () => {
    const rows = await app.db
      .select({
        id: podcasts.id,
        title: podcasts.title,
        author: podcasts.author,
        imageUrl: podcasts.imageUrl,
        feedUrl: podcasts.feedUrl,
        episodeCount: sql<number>`count(${episodes.id})::int`,
      })
      .from(podcasts)
      .leftJoin(episodes, eq(episodes.podcastId, podcasts.id))
      .groupBy(podcasts.id)
      .orderBy(desc(podcasts.createdAt));
    return { podcasts: rows };
  });

  app.get("/:id", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Podcast not found" });
    const [podcast] = await app.db.select().from(podcasts).where(eq(podcasts.id, params.data.id)).limit(1);
    if (!podcast) return reply.code(404).send({ error: "Podcast not found" });
    return { podcast };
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
      .select()
      .from(episodes)
      .where(eq(episodes.podcastId, podcast.id))
      .orderBy(sql`${episodes.publishedAt} desc nulls last`, desc(episodes.createdAt))
      .limit(limit + 1)
      .offset(offset);
    const hasMore = rows.length > limit;
    return { episodes: rows.slice(0, limit), nextOffset: hasMore ? offset + limit : null };
  });
};
