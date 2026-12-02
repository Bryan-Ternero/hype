import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { fetchFeed } from "./lib/rss.js";

const config = loadConfig();
const { db, close } = createDb(config.databaseUrl);
const app = await buildApp({
  db,
  jwtSecret: config.jwtSecret,
  webOrigin: config.webOrigin,
  secureCookies: config.production,
  fetchFeed,
  logger: true,
});
app.addHook("onClose", close);
await app.listen({ port: config.port, host: "0.0.0.0" });
