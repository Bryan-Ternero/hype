import { timingSafeEqual } from "node:crypto";
import { count, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { clips, jobs, transcripts, type JobStatus } from "../db/schema.js";

export interface MetricsOptions {
  /** When set, requests need `Authorization: Bearer <token>`. */
  token: string | null;
  /** USD charged per minute of transcribed audio (Whisper list price is 0.006). */
  costPerAudioMinute: number;
}

const STATUSES: JobStatus[] = ["queued", "running", "done", "failed"];

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.startsWith("Bearer ") ? header.slice(7) : "");
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const round = (n: number, digits: number) => Number(n.toFixed(digits));

export const metricsRoutes: FastifyPluginAsync<MetricsOptions> = async (app, opts) => {
  app.get("/metrics", async (req, reply) => {
    if (opts.token && !tokenMatches(req.headers.authorization, opts.token)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }

    const jobRows = await app.db.select({ type: jobs.type, status: jobs.status, n: count() }).from(jobs).groupBy(jobs.type, jobs.status);
    const jobCounts: Record<string, Record<JobStatus, number>> = {};
    for (const r of jobRows) {
      jobCounts[r.type] ??= Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
      jobCounts[r.type][r.status] = r.n;
    }

    const [t] = await app.db
      .select({
        n: count(),
        avgMs: sql<number | null>`avg(${transcripts.processingMs})::float8`,
        p95Ms: sql<number | null>`(percentile_cont(0.95) within group (order by ${transcripts.processingMs}))::float8`,
        audioSeconds: sql<number>`coalesce(sum(${transcripts.audioSeconds}), 0)::float8`,
      })
      .from(transcripts);
    const [c] = await app.db.select({ n: count() }).from(clips);

    const audioMinutes = round(t.audioSeconds / 60, 2);
    return {
      jobs: jobCounts,
      transcripts: {
        count: t.n,
        avgProcessingMs: t.avgMs === null ? null : round(t.avgMs, 1),
        p95ProcessingMs: t.p95Ms === null ? null : round(t.p95Ms, 1),
        audioMinutes,
      },
      clips: { total: c.n },
      cost: {
        usdPerAudioMinute: opts.costPerAudioMinute,
        estimatedTranscriptionUsd: round(audioMinutes * opts.costPerAudioMinute, 4),
      },
    };
  });
};
