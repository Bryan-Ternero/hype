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

const GROQ_URL = "https://api.groq.com/openai/v1";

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
    // GROQ_API_KEY alone configures both services on Groq's free tier; explicit vars win.
    transcribe: {
      apiKey: env.TRANSCRIBE_API_KEY || env.GROQ_API_KEY || null,
      baseUrl: env.TRANSCRIBE_BASE_URL ?? (env.TRANSCRIBE_API_KEY || !env.GROQ_API_KEY ? "https://api.openai.com/v1" : GROQ_URL),
      model: env.TRANSCRIBE_MODEL ?? (env.TRANSCRIBE_API_KEY || !env.GROQ_API_KEY ? "whisper-1" : "whisper-large-v3-turbo"),
    },
    llm: {
      apiKey: env.LLM_API_KEY || env.GROQ_API_KEY || null,
      baseUrl: env.LLM_BASE_URL ?? (env.LLM_API_KEY || !env.GROQ_API_KEY ? "https://api.openai.com/v1" : GROQ_URL),
      model: env.LLM_MODEL ?? (env.LLM_API_KEY || !env.GROQ_API_KEY ? "gpt-4o-mini" : "llama-3.3-70b-versatile"),
    },
    trustProxy: env.TRUST_PROXY === "true",
    metricsToken: env.METRICS_TOKEN || null,
    costPerAudioMinute: Number(env.COST_PER_AUDIO_MINUTE ?? 0.006),
    // Default: <repo>/storage (this file lives in apps/api/src).
    storageDir: env.STORAGE_DIR ?? fileURLToPath(new URL("../../../storage", import.meta.url)),
  };
}
