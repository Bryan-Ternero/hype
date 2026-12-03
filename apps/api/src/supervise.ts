import { spawn, type ChildProcess } from "node:child_process";

export interface ProcessSpec {
  name: string;
  command: string;
  args: string[];
}

export interface SuperviseOptions {
  /** Signals the supervisor listens for and forwards to the children (default SIGINT/SIGTERM). */
  signals?: NodeJS.Signals[];
  /** Grace period after the first exit before the remaining children are SIGKILLed. */
  killAfterMs?: number;
  log?: (msg: string) => void;
}

/**
 * Runs several processes in one container. As soon as any of them exits (or a termination signal
 * arrives) the others are asked to stop and the promise resolves with the exit code the container
 * should use: the code of the first child to die (1 when it was killed by a signal or exited 0
 * unexpectedly), or 0 when a termination signal triggered a clean shutdown.
 */
export function superviseProcesses(specs: ProcessSpec[], opts: SuperviseOptions = {}): Promise<number> {
  const log = opts.log ?? ((m) => console.log(`[start-all] ${m}`));
  const signals = opts.signals ?? ["SIGINT", "SIGTERM"];
  const killAfterMs = opts.killAfterMs ?? 10_000;

  return new Promise((resolve) => {
    const children: { name: string; child: ChildProcess; exited: boolean }[] = [];
    let code: number | null = null;
    let requested = false;
    let killTimer: NodeJS.Timeout | undefined;

    const finishIfDone = () => {
      if (!children.every((c) => c.exited)) return;
      if (killTimer) clearTimeout(killTimer);
      for (const sig of signals) process.off(sig, handlers[sig]!);
      resolve(code ?? 0);
    };

    const stopAll = () => {
      for (const c of children) if (!c.exited) c.child.kill("SIGTERM");
      killTimer ??= setTimeout(() => {
        for (const c of children) if (!c.exited) c.child.kill("SIGKILL");
      }, killAfterMs);
      killTimer.unref();
    };

    const handlers: Partial<Record<NodeJS.Signals, () => void>> = {};
    for (const sig of signals) {
      handlers[sig] = () => {
        requested = true;
        code ??= 0;
        log(`received ${sig}, stopping`);
        stopAll();
      };
      process.on(sig, handlers[sig]!);
    }

    for (const spec of specs) {
      const entry = { name: spec.name, child: spawn(spec.command, spec.args, { stdio: "inherit" }), exited: false };
      children.push(entry);
      const onEnd = (exitCode: number | null, signal: NodeJS.Signals | null) => {
        if (entry.exited) return;
        entry.exited = true;
        if (code === null && !requested) {
          code = exitCode && exitCode > 0 ? exitCode : 1;
          log(`${spec.name} exited (${signal ?? `code ${exitCode}`}), stopping the rest`);
          stopAll();
        }
        finishIfDone();
      };
      entry.child.on("exit", onEnd);
      entry.child.on("error", (err) => {
        log(`${spec.name} failed to start: ${err.message}`);
        onEnd(1, null);
      });
    }
  });
}
