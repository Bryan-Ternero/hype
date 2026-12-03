import { describe, expect, it } from "vitest";
import { superviseProcesses, type ProcessSpec } from "../src/supervise.js";

const node = (name: string, code: string): ProcessSpec => ({ name, command: process.execPath, args: ["-e", code] });
const quiet = { log: () => {}, signals: [] as NodeJS.Signals[], killAfterMs: 2000 };

describe("superviseProcesses", () => {
  it("exits with the code of the first child that dies and stops the other", async () => {
    const started = Date.now();
    const code = await superviseProcesses(
      [node("long", "setTimeout(() => {}, 60000)"), node("dies", "setTimeout(() => process.exit(3), 300)")],
      quiet,
    );
    expect(code).toBe(3);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("treats a clean exit of one child as a failure of the container", async () => {
    const code = await superviseProcesses(
      [node("long", "setTimeout(() => {}, 60000)"), node("quits", "setTimeout(() => process.exit(0), 300)")],
      quiet,
    );
    expect(code).toBe(1);
  });

  it("reports a command that cannot start", async () => {
    const code = await superviseProcesses(
      [node("long", "setTimeout(() => {}, 60000)"), { name: "missing", command: "definitely-not-a-binary-xyz", args: [] }],
      quiet,
    );
    expect(code).toBe(1);
  });

  it("returns 0 when every child exits after a requested shutdown", async () => {
    const promise = superviseProcesses([node("a", "setTimeout(() => {}, 60000)")], { ...quiet, signals: ["SIGTERM"] });
    await new Promise((r) => setTimeout(r, 500));
    process.emit("SIGTERM");
    expect(await promise).toBe(0);
  });
});
