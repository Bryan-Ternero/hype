import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "../src/app.js";
import type { Db } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import { FeedError, parseFeed } from "../src/lib/rss.js";

export const FEED_URL = "https://devtalks.example.com/feed.xml";
export const feedXml = readFileSync(new URL("./fixtures/feed.xml", import.meta.url), "utf8");

export async function setup() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  const fetched: string[] = [];
  const app = await buildApp({
    db: db as unknown as Db,
    jwtSecret: "test-secret-test-secret-test-secret!",
    webOrigin: "http://localhost:3000",
    secureCookies: false,
    fetchFeed: async (url) => {
      fetched.push(url);
      if (url === FEED_URL) return parseFeed(feedXml);
      throw new FeedError("Could not read RSS feed");
    },
  });
  return { app, db, client, fetched };
}

export async function registerUser(app: Awaited<ReturnType<typeof setup>>["app"], email = "ana@example.com") {
  const res = await app.inject({ method: "POST", url: "/auth/register", payload: { email, password: "supersecret1" } });
  const cookie = res.cookies.find((c) => c.name === "hype_session");
  return { res, cookie: `hype_session=${cookie?.value}` };
}
