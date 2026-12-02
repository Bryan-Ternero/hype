// Loads apps/api/.env.local (git-ignored) for local development, if present.
// Real environment variables always win over the file.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../.env.local", import.meta.url));
if (existsSync(file)) process.loadEnvFile(file);
