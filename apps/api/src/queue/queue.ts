import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { jobs } from "../db/schema.js";

export type Job = typeof jobs.$inferSelect;

export interface EnqueueInput {
  type: string;
  key: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
}

/**
 * Enqueues a job identified by a natural key. Re-enqueueing a queued, running or done job
 * returns it unchanged; a failed job is reset so the user can retry it.
 */
export async function enqueue(db: Db, input: EnqueueInput): Promise<{ job: Job; created: boolean }> {
  const [inserted] = await db
    .insert(jobs)
    .values({ type: input.type, key: input.key, payload: input.payload, maxAttempts: input.maxAttempts ?? 3 })
    .onConflictDoNothing({ target: jobs.key })
    .returning();
  if (inserted) return { job: inserted, created: true };

  const [retried] = await db
    .update(jobs)
    .set({ status: "queued", attempts: 0, runAt: new Date(), lastError: null, progress: null, lockedAt: null, updatedAt: new Date() })
    .where(and(eq(jobs.key, input.key), eq(jobs.status, "failed")))
    .returning();
  if (retried) return { job: retried, created: true };

  const [existing] = await db.select().from(jobs).where(eq(jobs.key, input.key)).limit(1);
  return { job: existing, created: false };
}

/** Atomically claims the next due job. Safe with many concurrent workers (SKIP LOCKED). */
export async function claim(db: Db, types: string[]): Promise<Job | null> {
  const next = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.status, "queued"), lte(jobs.runAt, sql`now()`), inArray(jobs.type, types)))
    .orderBy(asc(jobs.runAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [job] = await db
    .update(jobs)
    .set({ status: "running", lockedAt: sql`now()`, attempts: sql`${jobs.attempts} + 1`, updatedAt: sql`now()` })
    .where(inArray(jobs.id, next))
    .returning();
  return job ?? null;
}

export async function complete(db: Db, id: string): Promise<void> {
  await db
    .update(jobs)
    .set({ status: "done", lockedAt: null, lastError: null, progress: null, updatedAt: new Date() })
    .where(eq(jobs.id, id));
}

/** Exponential backoff: 30 s, 60 s, 120 s... */
export function backoffMs(attempts: number): number {
  return 30_000 * 2 ** Math.max(0, attempts - 1);
}

/** Records a failure: retries later with backoff, or marks the job failed after maxAttempts. */
export async function fail(db: Db, job: Job, error: string, permanent = false): Promise<"retry" | "failed"> {
  const exhausted = permanent || job.attempts >= job.maxAttempts;
  await db
    .update(jobs)
    .set({
      status: exhausted ? "failed" : "queued",
      runAt: exhausted ? job.runAt : new Date(Date.now() + backoffMs(job.attempts)),
      lockedAt: null,
      progress: null,
      lastError: error.slice(0, 1000),
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, job.id));
  return exhausted ? "failed" : "retry";
}

export async function setProgress(db: Db, id: string, progress: string): Promise<void> {
  await db.update(jobs).set({ progress, updatedAt: new Date() }).where(eq(jobs.id, id));
}

/** Requeues jobs whose worker died mid-run (lock older than `staleMs`). */
export async function recoverStale(db: Db, staleMs: number): Promise<number> {
  const rows = await db
    .update(jobs)
    .set({ status: "queued", lockedAt: null, updatedAt: new Date() })
    .where(and(eq(jobs.status, "running"), lt(jobs.lockedAt, new Date(Date.now() - staleMs))))
    .returning({ id: jobs.id });
  return rows.length;
}

export async function findByKey(db: Db, key: string): Promise<Job | null> {
  const [job] = await db.select().from(jobs).where(eq(jobs.key, key)).limit(1);
  return job ?? null;
}
