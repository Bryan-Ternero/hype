import { eq, and } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { episodes, podcasts } from "../db/schema.js";
import { storeFeed } from "../lib/import-feed.js";
import { classifyUrl, resolveSpotify, SPOTIFY_EXCLUSIVE_MESSAGE, SpotifyLookupError } from "../lib/resolve.js";
import { FeedError } from "../lib/rss.js";
import { fetchYouTubeVideo, watchUrl, YouTubeLookupError } from "../lib/youtube.js";
import { enqueueTranscription } from "../transcription/transcribe-job.js";

const body = z.object({ url: z.string().min(1).max(2048) });

export const importRoutes: FastifyPluginAsync = async (app) => {
  app.post("/", { preHandler: app.requireUser, config: { rateLimit: app.routeLimit("write") } }, async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid input" });
    const link = classifyUrl(parsed.data.url);
    if (link.kind === "invalid") return reply.code(400).send({ error: link.error });
    const userId = req.user.sub;

    if (link.kind === "rss") {
      let feed;
      try {
        feed = await app.fetchFeed(link.url);
      } catch (err) {
        if (err instanceof FeedError) return reply.code(422).send({ error: "Could not read RSS feed" });
        throw err;
      }
      const result = await storeFeed(app.db, link.url, feed, userId);
      return reply.code(result.created ? 201 : 200).send({ kind: "rss", podcast: result.podcast, episodesImported: feed.episodes.length });
    }

    if (link.kind === "spotify") {
      let resolved;
      try {
        resolved = await resolveSpotify(link, { fetch: app.httpFetch, fetchFeed: app.fetchFeed });
      } catch (err) {
        if (err instanceof SpotifyLookupError) {
          if (err.status === 502) req.log.warn({ err: err.cause instanceof Error ? err.cause.message : err.message }, "spotify lookup failed");
          return reply.code(err.status).send({ error: err.message });
        }
        throw err;
      }
      if (!resolved) return reply.code(422).send({ error: SPOTIFY_EXCLUSIVE_MESSAGE });
      const result = await storeFeed(app.db, resolved.feedUrl, resolved.feed, userId);
      let episodeId: string | undefined;
      if (resolved.episodeGuid) {
        const [row] = await app.db
          .select({ id: episodes.id })
          .from(episodes)
          .where(and(eq(episodes.podcastId, result.podcast.id), eq(episodes.guid, resolved.episodeGuid)))
          .limit(1);
        episodeId = row?.id;
      }
      return reply
        .code(result.created ? 201 : 200)
        .send({ kind: "spotify", podcast: result.podcast, episodesImported: resolved.feed.episodes.length, ...(episodeId ? { episodeId } : {}) });
    }

    // YouTube (experimental): one synthetic podcast per channel, one episode per video.
    let video;
    try {
      video = await fetchYouTubeVideo(app.ytdlp, link.videoId, (msg, fields) => req.log.warn(fields, msg));
    } catch (err) {
      if (err instanceof YouTubeLookupError) return reply.code(err.status).send({ error: err.message, experimental: true });
      throw err;
    }
    const feedUrl = `youtube:channel:${video.channelId}`;
    const result = await app.db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.feedUrl, feedUrl)).limit(1);
      const [podcast] = await tx
        .insert(podcasts)
        .values({
          feedUrl,
          title: video.channelName,
          author: video.channelName,
          imageUrl: video.thumbnail,
          siteUrl: `https://www.youtube.com/channel/${video.channelId}`,
          source: "youtube",
          importedBy: userId,
        })
        .onConflictDoUpdate({ target: podcasts.feedUrl, set: { title: video.channelName, author: video.channelName, refreshedAt: new Date() } })
        .returning();
      const [known] = await tx
        .select({ id: episodes.id })
        .from(episodes)
        .where(and(eq(episodes.podcastId, podcast.id), eq(episodes.guid, `youtube:${video.videoId}`)))
        .limit(1);
      const values = {
        title: video.title,
        description: video.description,
        audioUrl: watchUrl(video.videoId),
        durationSec: video.durationSec,
        publishedAt: video.publishedAt,
      };
      const [episode] = await tx
        .insert(episodes)
        .values({ podcastId: podcast.id, guid: `youtube:${video.videoId}`, source: "youtube", ...values })
        .onConflictDoUpdate({ target: [episodes.podcastId, episodes.guid], set: values })
        .returning({ id: episodes.id });
      return { podcast, episodeId: episode.id, created: !existing || !known };
    });
    await enqueueTranscription(app.db, result.episodeId);
    return reply
      .code(result.created ? 201 : 200)
      .send({ kind: "youtube", podcast: result.podcast, episodeId: result.episodeId, experimental: true });
  });
};
