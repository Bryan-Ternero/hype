import { eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { contentTypeFor, isSafeKey } from "../clips/storage.js";
import { clips, episodes, podcasts } from "../db/schema.js";
import { withDubs } from "../dubs/views.js";

const idParams = z.object({ id: z.uuid() });

export const mediaUrl = (audioKey: string) => `/media/${audioKey}`;

export function clipView(c: typeof clips.$inferSelect) {
  return {
    id: c.id,
    episodeId: c.episodeId,
    startSec: c.startSec,
    endSec: c.endSec,
    title: c.title,
    summary: c.summary,
    topics: c.topics,
    score: c.score,
    captions: c.captions,
    audioUrl: mediaUrl(c.audioKey),
    createdAt: c.createdAt,
  };
}

/** Parses a single `bytes=a-b` range; null when absent, "invalid" when unsatisfiable. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start > end || start >= size ? "invalid" : { start, end };
}

export const clipRoutes: FastifyPluginAsync = async (app) => {
  app.get("/clips/:id", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Clip not found" });
    const [row] = await app.db
      .select({ clip: clips, episode: episodes, podcast: podcasts })
      .from(clips)
      .innerJoin(episodes, eq(clips.episodeId, episodes.id))
      .innerJoin(podcasts, eq(episodes.podcastId, podcasts.id))
      .where(eq(clips.id, params.data.id))
      .limit(1);
    if (!row) return reply.code(404).send({ error: "Clip not found" });
    return {
      clip: (await withDubs(app.db, [clipView(row.clip)]))[0],
      episode: { id: row.episode.id, title: row.episode.title, audioUrl: row.episode.audioUrl, durationSec: row.episode.durationSec, publishedAt: row.episode.publishedAt },
      podcast: { id: row.podcast.id, title: row.podcast.title, author: row.podcast.author, imageUrl: row.podcast.imageUrl },
    };
  });

  app.get<{ Params: { key: string } }>("/media/:key", async (req, reply) => {
    const { key } = req.params;
    const size = isSafeKey(key) ? await app.storage.size(key) : null;
    if (size === null) return reply.code(404).send({ error: "Not found" });
    reply.header("content-type", contentTypeFor(key)).header("accept-ranges", "bytes").header("cache-control", "public, max-age=31536000, immutable");
    const range = parseRange(req.headers.range, size);
    if (range === "invalid") return reply.code(416).header("content-range", `bytes */${size}`).send();
    if (range) {
      return reply
        .code(206)
        .header("content-range", `bytes ${range.start}-${range.end}/${size}`)
        .header("content-length", range.end - range.start + 1)
        .send(app.storage.read(key, range));
    }
    return reply.header("content-length", size).send(app.storage.read(key));
  });
};
