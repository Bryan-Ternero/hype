// Single-container entry point (Fly.io, Render): HTTP server + queue worker, exits when either dies.
import { superviseProcesses } from "./supervise.js";

// Hosts without a release/pre-deploy step (Render free) migrate on boot. Drizzle's migrator only
// applies pending migrations, so this is idempotent; a failure aborts the start.
if (process.env.MIGRATE_ON_START === "true") await import("./db/migrate.js");

const tsx = (file: string) => ({ command: process.execPath, args: ["--import", "tsx", file] });

process.exitCode = await superviseProcesses([
  { name: "server", ...tsx("src/server.ts") },
  { name: "worker", ...tsx("src/worker.ts") },
]);
