// Single-container entry point (Fly.io): HTTP server + queue worker, exits when either dies.
import { superviseProcesses } from "./supervise.js";

const tsx = (file: string) => ({ command: process.execPath, args: ["--import", "tsx", file] });

process.exitCode = await superviseProcesses([
  { name: "server", ...tsx("src/server.ts") },
  { name: "worker", ...tsx("src/worker.ts") },
]);
