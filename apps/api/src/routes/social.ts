import { and, eq, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { clips, likes, saves } from "../db/schema.js";
import { decodeCursor, feedPage, feedQuery } from "../lib/feed.js";

const idParams = z.object({ id: z.uuid() });
const savedQuery = feedQuery.omit({ mode: true });
const invalid = { error: "Invalid input" };

export const socialRoutes: FastifyPluginAsync = async (app) => {
  function parsePage<T extends { cursor?: string }>(data: T) {
    if (data.cursor === undefined) return { cursor: null };
    const cursor = decodeCursor(data.cursor);
    return cursor ? { cursor } : null;
  }

  app.get("/feed", async (req, reply) => {
    const q = feedQuery.safeParse(req.query);
    const page = q.success ? parsePage(q.data) : null;
    if (!q.success || !page) return reply.code(400).send(invalid);
    const viewerId = await app.optionalUserId(req);
    if (q.data.mode === "following" && !viewerId) return reply.code(401).send({ error: "Unauthorized" });
    return feedPage(app.db, { source: q.data.mode, viewerId, cursor: page.cursor, limit: q.data.limit });
  });

  app.get("/me/saved", { preHandler: app.requireUser }, async (req, reply) => {
    const q = savedQuery.safeParse(req.query);
    const page = q.success ? parsePage(q.data) : null;
    if (!q.success || !page) return reply.code(400).send(invalid);
    return feedPage(app.db, { source: "saved", viewerId: req.user.sub, cursor: page.cursor, limit: q.data.limit });
  });

  const likeCount = async (clipId: string) =>
    (await app.db.select({ n: sql<number>`count(*)::int` }).from(likes).where(eq(likes.clipId, clipId)))[0].n;

  async function clipExists(id: string): Promise<string | null> {
    const params = idParams.safeParse({ id });
    if (!params.success) return null;
    const [row] = await app.db.select({ id: clips.id }).from(clips).where(eq(clips.id, params.data.id)).limit(1);
    return row?.id ?? null;
  }

  app.put<{ Params: { id: string } }>("/clips/:id/like", { preHandler: app.requireUser }, async (req, reply) => {
    const clipId = await clipExists(req.params.id);
    if (!clipId) return reply.code(404).send({ error: "Clip not found" });
    await app.db.insert(likes).values({ userId: req.user.sub, clipId }).onConflictDoNothing();
    return { liked: true, likeCount: await likeCount(clipId) };
  });

  app.delete<{ Params: { id: string } }>("/clips/:id/like", { preHandler: app.requireUser }, async (req, reply) => {
    const clipId = await clipExists(req.params.id);
    if (!clipId) return reply.code(404).send({ error: "Clip not found" });
    await app.db.delete(likes).where(and(eq(likes.userId, req.user.sub), eq(likes.clipId, clipId)));
    return { liked: false, likeCount: await likeCount(clipId) };
  });

  app.put<{ Params: { id: string } }>("/clips/:id/save", { preHandler: app.requireUser }, async (req, reply) => {
    const clipId = await clipExists(req.params.id);
    if (!clipId) return reply.code(404).send({ error: "Clip not found" });
    await app.db.insert(saves).values({ userId: req.user.sub, clipId }).onConflictDoNothing();
    return { saved: true, likeCount: await likeCount(clipId) };
  });

  app.delete<{ Params: { id: string } }>("/clips/:id/save", { preHandler: app.requireUser }, async (req, reply) => {
    const clipId = await clipExists(req.params.id);
    if (!clipId) return reply.code(404).send({ error: "Clip not found" });
    await app.db.delete(saves).where(and(eq(saves.userId, req.user.sub), eq(saves.clipId, clipId)));
    return { saved: false, likeCount: await likeCount(clipId) };
  });
};
