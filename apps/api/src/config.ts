export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  webOrigin: string;
  production: boolean;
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
  };
}
