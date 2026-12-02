import { fileURLToPath } from "node:url";

export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  webOrigin: string;
  production: boolean;
  transcribe: { apiKey: string | null; baseUrl: string; model: string };
  llm: { apiKey: string | null; baseUrl: string; model: string };
  storageDir: string;
  trustProxy: boolean;
  metricsToken: string | null;
  costPerAudioMinute: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === "production";
  const jwtSecret = env.JWT_SECRET ?? (production ? "" : "dev-only-insecure-secret-change-me");
  if (jwtSecret.length < 32 && production) {
    throw new Error("JWT_SECRET must be set to at least 32 characters in production");
  }
  return {
    port: Number(env.PORT ?? 4000),
    databaseUrl: env.DATABASE_URL ?? "postgres://hype:hype@localhost:5433/hype",
    jwtSecret,
    webOrigin: env.WEB_ORIGIN ?? "http://localhost:3000",
    production,
    transcribe: {
      apiKey: env.TRANSCRIBE_API_KEY || null,
      baseUrl: env.TRANSCRIBE_BASE_URL ?? "https://api.openai.com/v1",
      model: env.TRANSCRIBE_MODEL ?? "whisper-1",
    },
    llm: {
      apiKey: env.LLM_API_KEY || null,
      baseUrl: env.LLM_BASE_URL ?? "https://api.openai.com/v1",
      model: env.LLM_MODEL ?? "gpt-4o-mini",
    },
    trustProxy: env.TRUST_PROXY === "true",
    metricsToken: env.METRICS_TOKEN || null,
    costPerAudioMinute: Number(env.COST_PER_AUDIO_MINUTE ?? 0.006),
    // Default: <repo>/storage (this file lives in apps/api/src).
    storageDir: env.STORAGE_DIR ?? fileURLToPath(new URL("../../../storage", import.meta.url)),
  };
}
