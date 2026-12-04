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
  /** `disk` (STORAGE_DIR) or `postgres` (media table; for hosts without a persistent disk). */
  storageDriver: "disk" | "postgres";
  /** yt-dlp executable (YTDLP_PATH). */
  ytdlpPath: string;
  /** Piper TTS executable (PIPER_PATH) and the folder with the voice models (PIPER_VOICES_DIR). */
  piperPath: string;
  piperVoicesDir: string;
  /** DUB_DUCK_ORIGINAL (default true): keep the original audio at ~10% volume under the dubbed voice. */
  dubDuckOriginal: boolean;
  trustProxy: false | number;
  metricsEnabled: boolean;
  metricsToken: string | null;
  costPerAudioMinute: number;
  /** Null when GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not both set. */
  google: { clientId: string; clientSecret: string; publicApiUrl: string } | null;
}

const GROQ_URL = "https://api.groq.com/openai/v1";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === "production";
  const jwtSecret = env.JWT_SECRET ?? (production ? "" : "dev-only-insecure-secret-change-me");
  if (jwtSecret.length < 32 && production) {
    throw new Error("JWT_SECRET must be set to at least 32 characters in production");
  }
  const storageDriver = env.STORAGE_DRIVER ?? "disk";
  if (storageDriver !== "disk" && storageDriver !== "postgres") throw new Error("STORAGE_DRIVER must be `disk` or `postgres`");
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
      model: env.LLM_MODEL ?? (env.LLM_API_KEY || !env.GROQ_API_KEY ? "gpt-4o-mini" : "openai/gpt-oss-120b"),
    },
    // Number of trusted proxy hops in front of the API; never trust every hop (spoofable X-Forwarded-For).
    trustProxy: env.TRUST_PROXY === "true" ? 1 : Number(env.TRUST_PROXY) > 0 ? Number(env.TRUST_PROXY) : false,
    // In production /metrics is only served behind METRICS_TOKEN.
    metricsEnabled: !production || Boolean(env.METRICS_TOKEN),
    metricsToken: env.METRICS_TOKEN || null,
    costPerAudioMinute: Number(env.COST_PER_AUDIO_MINUTE ?? 0.006),
    google:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, publicApiUrl: env.PUBLIC_API_URL || "http://localhost:4000" }
        : null,
    // Default: <repo>/storage (this file lives in apps/api/src).
    ytdlpPath: env.YTDLP_PATH || "yt-dlp",
    storageDriver,
    piperPath: env.PIPER_PATH || "piper",
    piperVoicesDir: env.PIPER_VOICES_DIR || fileURLToPath(new URL("../../../storage/piper-voices", import.meta.url)),
    dubDuckOriginal: !(env.DUB_DUCK_ORIGINAL === "false" || env.DUB_DUCK_ORIGINAL === "0"),
    storageDir: env.STORAGE_DIR ?? fileURLToPath(new URL("../../../storage", import.meta.url)),
  };
}
