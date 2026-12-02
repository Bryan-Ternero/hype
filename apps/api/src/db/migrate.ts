import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { loadConfig } from "../config.js";

const sql = postgres(loadConfig().databaseUrl, { max: 1 });
await migrate(drizzle(sql), {
  migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
});
await sql.end();
console.log("migrations applied");
