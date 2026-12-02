import type { Db } from "../db/client.js";
import { claim, complete, fail, recoverStale, setProgress, type Job } from "./queue.js";

/** Throw this for errors that retrying cannot fix (e.g. the audio URL returns 404). */
export class PermanentJobError extends Error {}

export interface JobContext {
  db: Db;
  job: Job;
  progress: (text: string) => Promise<void>;
}
export type JobHandler = (ctx: JobContext) => Promise<void>;

export interface WorkerLogger {
  info: (msg: string) => void;
  error: (msg: string) => void;
}

/** Claims and runs at most one job. Returns the outcome, or "idle" when nothing is due. */
export async function runOnce(
  db: Db,
  handlers: Record<string, JobHandler>,
  log: WorkerLogger = console,
): Promise<"idle" | "done" | "retry" | "failed"> {
  const job = await claim(db, Object.keys(handlers));
  if (!job) return "idle";
  const started = Date.now();
  try {
    await handlers[job.type]({
      db,
      job,
      progress: (text) => setProgress(db, job.id, text),
    });
    await complete(db, job.id);
    log.info(`job ${job.type} ${job.key} done in ${Date.now() - started} ms`);
    return "done";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const outcome = await fail(db, job, message, err instanceof PermanentJobError);
    log.error(`job ${job.type} ${job.key} attempt ${job.attempts} ${outcome}: ${message}`);
    return outcome;
  }
}

/** Polls forever until `signal` aborts. */
export async function runWorker(
  db: Db,
  handlers: Record<string, JobHandler>,
  opts: { pollMs?: number; staleMs?: number; signal?: AbortSignal; log?: WorkerLogger } = {},
): Promise<void> {
  const { pollMs = 2000, staleMs = 30 * 60_000, signal, log = console } = opts;
  let lastRecovery = 0;
  while (!signal?.aborted) {
    if (Date.now() - lastRecovery > 60_000) {
      const recovered = await recoverStale(db, staleMs);
      if (recovered > 0) log.info(`requeued ${recovered} stale job(s)`);
      lastRecovery = Date.now();
    }
    const outcome = await runOnce(db, handlers, log).catch((err) => {
      log.error(`worker loop error: ${err instanceof Error ? err.message : err}`);
      return "idle" as const;
    });
    if (outcome === "idle") await new Promise((r) => setTimeout(r, pollMs));
  }
}
