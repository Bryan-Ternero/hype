import { asc, eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { highlightsKey } from "../clips/highlights-job.js";
import { clips, episodes, transcripts } from "../db/schema.js";
import { clipView } from "./clips.js";
import { findByKey, type Job } from "../queue/queue.js";
import { enqueueTranscription, transcribeKey } from "../transcription/transcribe-job.js";

const idParams = z.object({ id: z.uuid() });

export const jobView = (job: Job | null) =>
  job
    ? { status: job.status, progress: job.progress, attempts: job.attempts, error: job.status === "failed" ? job.lastError : null }
    : { status: "none" as const, progress: null, attempts: 0, error: null };

export const episodeRoutes: FastifyPluginAsync = async (app) => {
  app.post("/:id/transcribe", { preHandler: app.requireUser, config: { rateLimit: app.routeLimit("write") } }, async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Episode not found" });
    const [episode] = await app.db.select({ id: episodes.id }).from(episodes).where(eq(episodes.id, params.data.id)).limit(1);
    if (!episode) return reply.code(404).send({ error: "Episode not found" });
    const { job } = await enqueueTranscription(app.db, episode.id);
    return reply.code(202).send({ job: jobView(job) });
  });

  app.get("/:id/transcript", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Episode not found" });
    const [episode] = await app.db.select({ id: episodes.id }).from(episodes).where(eq(episodes.id, params.data.id)).limit(1);
    if (!episode) return reply.code(404).send({ error: "Episode not found" });
    const [transcript] = await app.db.select().from(transcripts).where(eq(transcripts.episodeId, episode.id)).limit(1);
    const job = await findByKey(app.db, transcribeKey(episode.id));
    return { job: jobView(job), transcript: transcript ?? null };
  });

  app.get("/:id/clips", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Episode not found" });
    const [episode] = await app.db.select({ id: episodes.id }).from(episodes).where(eq(episodes.id, params.data.id)).limit(1);
    if (!episode) return reply.code(404).send({ error: "Episode not found" });
    const rows = await app.db.select().from(clips).where(eq(clips.episodeId, episode.id)).orderBy(asc(clips.startSec));
    const job = await findByKey(app.db, highlightsKey(episode.id));
    return { job: jobView(job), clips: rows.map(clipView) };
  });
};
