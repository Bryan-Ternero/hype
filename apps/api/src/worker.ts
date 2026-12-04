import "./local-env.js";
import { loadConfig } from "./config.js";
import { createStorage } from "./clips/storage.js";
import { createDb } from "./db/client.js";
import { runWorker } from "./queue/worker.js";
import { createHandlers } from "./transcription/setup.js";

const config = loadConfig();
const { db, close } = createDb(config.databaseUrl);
const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => controller.abort());
console.log(`worker started (transcription model: ${config.transcribe.apiKey ? config.transcribe.model : "not configured"}, highlights model: ${config.llm.apiKey ? config.llm.model : "not configured"})`);
await runWorker(db, createHandlers(config, createStorage(config, db)), { signal: controller.signal });
await close();
