import { eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { clipDubs, clips, episodes, transcripts } from "../db/schema.js";
import { dubKey, enqueueDub } from "../dubs/dub-job.js";
import { DUB_LANGUAGES, LANGUAGE_NAME, normalizeLanguage } from "../dubs/lang.js";
import { findByKey } from "../queue/queue.js";
import { jobView } from "./episodes.js";

const idParams = z.object({ id: z.uuid() });
const body = z.object({ language: z.enum(DUB_LANGUAGES) });

export const dubRoutes: FastifyPluginAsync = async (app) => {
  app.post("/clips/:id/dub", { preHandler: app.requireUser, config: { rateLimit: app.routeLimit("write") } }, async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Clip not found" });
    const [row] = await app.db
      .select({ id: clips.id, language: transcripts.language })
      .from(clips)
      .innerJoin(episodes, eq(clips.episodeId, episodes.id))
      .leftJoin(transcripts, eq(transcripts.episodeId, episodes.id))
      .where(eq(clips.id, params.data.id))
      .limit(1);
    if (!row) return reply.code(404).send({ error: "Clip not found" });
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid input" });
    const source = normalizeLanguage(row.language);
    if (!source) return reply.code(422).send({ error: "Dubbing supports English and Spanish clips only" });
    if (source === parsed.data.language) return reply.code(400).send({ error: `This clip is already in ${LANGUAGE_NAME[source]}` });
    const { job } = await enqueueDub(app.db, row.id, parsed.data.language);
    return reply.code(202).send({ job: jobView(job) });
  });

  app.get("/clips/:id/dubs", async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "Clip not found" });
    const [clip] = await app.db.select({ id: clips.id }).from(clips).where(eq(clips.id, params.data.id)).limit(1);
    if (!clip) return reply.code(404).send({ error: "Clip not found" });
    const rows = await app.db.select().from(clipDubs).where(eq(clipDubs.clipId, clip.id));
    const out = [];
    for (const language of DUB_LANGUAGES) {
      const dub = rows.find((r) => r.language === language);
      const job = await findByKey(app.db, dubKey(clip.id, language));
      if (!dub && !job) continue;
      const view = jobView(job);
      out.push({
        language,
        status: dub && !job ? "done" : view.status,
        progress: view.progress,
        error: view.error,
        title: dub?.title ?? null,
        summary: dub?.summary ?? null,
        captions: dub?.captions ?? null,
        audioUrl: dub ? `/media/${dub.audioKey}` : null,
      });
    }
    return out;
  });
};
