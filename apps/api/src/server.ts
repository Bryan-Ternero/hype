import "./local-env.js";
import { buildApp } from "./app.js";
import { localStorage } from "./clips/storage.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { fetchFeed } from "./lib/rss.js";
import { execYtDlp } from "./lib/youtube.js";

const config = loadConfig();
const { db, close } = createDb(config.databaseUrl);
const app = await buildApp({
  db,
  jwtSecret: config.jwtSecret,
  webOrigin: config.webOrigin,
  secureCookies: config.production,
  fetchFeed,
  ytdlp: execYtDlp(config.ytdlpPath),
  storage: localStorage(config.storageDir),
  trustProxy: config.trustProxy,
  metricsEnabled: config.metricsEnabled,
  metricsToken: config.metricsToken,
  costPerAudioMinute: config.costPerAudioMinute,
  google: config.google,
  logger: true,
});
app.addHook("onClose", close);
await app.listen({ port: config.port, host: "0.0.0.0" });
