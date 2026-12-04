// Local preview without Docker: runs the API on an in-memory Postgres (PGlite).
// Data is lost when the process stops. Use `npm run dev` + docker compose for persistence.
import "./local-env.js";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "./app.js";
import { createStorage } from "./clips/storage.js";
import { loadConfig } from "./config.js";
import type { Db } from "./db/client.js";
import * as schema from "./db/schema.js";
import { fetchFeed } from "./lib/rss.js";
import { execYtDlp } from "./lib/youtube.js";
import { runWorker } from "./queue/worker.js";
import { createHandlers } from "./transcription/setup.js";

const config = loadConfig();
const db = drizzle(new PGlite(), { schema });
await migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
const app = await buildApp({
  db: db as unknown as Db,
  jwtSecret: config.jwtSecret,
  webOrigin: config.webOrigin,
  secureCookies: false,
  fetchFeed,
  ytdlp: execYtDlp(config.ytdlpPath),
  storage: createStorage(config, db as unknown as Db),
  metricsToken: config.metricsToken,
  costPerAudioMinute: config.costPerAudioMinute,
  google: config.google,
  logger: true,
});
await app.listen({ port: config.port, host: "127.0.0.1" });
console.log(`In-memory API ready on http://localhost:${config.port}`);

// In-memory mode has a single process, so the worker runs alongside the API.
void runWorker(db as unknown as Db, createHandlers(config, createStorage(config, db as unknown as Db)), { pollMs: 1000 });
