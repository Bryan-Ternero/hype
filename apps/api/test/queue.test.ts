import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claim, enqueue, findByKey, recoverStale } from "../src/queue/queue.js";
import { PermanentJobError, runOnce } from "../src/queue/worker.js";
import { setup } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  ctx = await setup();
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.client.close();
});

const silent = { info: () => {}, error: () => {} };
const job = { type: "test", key: "test:1", payload: { n: 1 } };

describe("job queue", () => {
  it("enqueue is idempotent by key", async () => {
    const a = await enqueue(ctx.db, job);
    const b = await enqueue(ctx.db, job);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.job.id).toBe(a.job.id);
  });

  it("claims a due job once and marks it running", async () => {
    await enqueue(ctx.db, job);
    const first = await claim(ctx.db, ["test"]);
    expect(first).toMatchObject({ key: "test:1", status: "running", attempts: 1 });
    expect(await claim(ctx.db, ["test"])).toBeNull();
    expect(await claim(ctx.db, ["other"])).toBeNull();
  });

  it("runs a handler and marks the job done", async () => {
    await enqueue(ctx.db, job);
    const seen: unknown[] = [];
    const outcome = await runOnce(ctx.db, { test: async ({ job }) => void seen.push(job.payload) }, silent);
    expect(outcome).toBe("done");
    expect(seen).toEqual([{ n: 1 }]);
    expect((await findByKey(ctx.db, "test:1"))?.status).toBe("done");
    expect(await runOnce(ctx.db, { test: async () => {} }, silent)).toBe("idle");
  });

  it("retries with backoff and fails after maxAttempts, keeping the last error", async () => {
    await enqueue(ctx.db, { ...job, maxAttempts: 2 });
    const boom = async () => {
      throw new Error("network down");
    };
    expect(await runOnce(ctx.db, { test: boom }, silent)).toBe("retry");
    const queued = await findByKey(ctx.db, "test:1");
    expect(queued).toMatchObject({ status: "queued", attempts: 1, lastError: "network down" });
    expect(queued!.runAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
    // Not due yet: backoff keeps it out of reach.
    expect(await runOnce(ctx.db, { test: boom }, silent)).toBe("idle");

    await ctx.client.query("update jobs set run_at = now() - interval '1 second'");
    expect(await runOnce(ctx.db, { test: boom }, silent)).toBe("failed");
    expect(await findByKey(ctx.db, "test:1")).toMatchObject({ status: "failed", attempts: 2 });
  });

  it("permanent errors fail immediately; re-enqueueing a failed job resets it", async () => {
    await enqueue(ctx.db, job);
    const outcome = await runOnce(ctx.db, { test: async () => { throw new PermanentJobError("404"); } }, silent);
    expect(outcome).toBe("failed");
    const again = await enqueue(ctx.db, job);
    expect(again.created).toBe(true);
    expect(again.job).toMatchObject({ status: "queued", attempts: 0, lastError: null });
  });

  it("requeues stale running jobs", async () => {
    await enqueue(ctx.db, job);
    await claim(ctx.db, ["test"]);
    expect(await recoverStale(ctx.db, 60_000)).toBe(0);
    await ctx.client.query("update jobs set locked_at = now() - interval '2 hours'");
    expect(await recoverStale(ctx.db, 60_000)).toBe(1);
    expect((await findByKey(ctx.db, "test:1"))?.status).toBe("queued");
  });
});
