import { cacheLife } from "next/cache";
import type { Clip } from "./api";

/** Server-side API base URL, absolute (Fly URL on Vercel, internal service name in Docker). */
// Env values are trimmed: dashboard/CLI input can carry a trailing newline, which breaks URLs.
const env = (name: string) => process.env[name]?.trim() || undefined;

export const SERVER_API_URL =
  env("API_URL") ??
  env("API_PROXY_TARGET") ??
  (env("NEXT_PUBLIC_API_URL")?.startsWith("http") ? env("NEXT_PUBLIC_API_URL") : undefined) ??
  "http://localhost:4000";

/** Public URL of the web app, used for absolute Open Graph URLs and share links. */
export const SITE_URL = env("SITE_URL") ?? env("PUBLIC_SITE_URL") ?? env("NEXT_PUBLIC_SITE_URL") ?? "http://localhost:3000";

export interface PublicClip {
  clip: Clip & { createdAt: string };
  episode: { id: string; title: string; audioUrl: string; durationSec: number | null };
  podcast: { id: string; title: string; author: string | null; imageUrl: string | null };
}

/**
 * Loads a clip for the public page. `null` means it does not exist (404); any other failure throws
 * so the error is neither cached nor shown as "not found".
 */
export async function fetchPublicClip(id: string): Promise<PublicClip | null> {
  "use cache";
  cacheLife("minutes");
  const res = await fetch(`${SERVER_API_URL}/clips/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API responded ${res.status} for clip ${id}`);
  return (await res.json()) as PublicClip;
}
