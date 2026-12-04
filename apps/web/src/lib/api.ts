/**
 * Base URL the browser uses for API calls. Production defaults to `/api`, which Vercel rewrites to
 * the API (see next.config.ts), so the browser only talks to the web origin and the session cookie
 * stays first-party. NEXT_PUBLIC_API_URL overrides it; local dev talks to the API directly.
 */
export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? (process.env.NODE_ENV === "production" ? "/api" : "http://localhost:4000");

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: init.body ? { "content-type": "application/json", ...init.headers } : init.headers,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? "Something went wrong");
  return body as T;
}

export interface User { id: string; email: string; name?: string | null; avatarUrl?: string | null }
export interface PodcastSummary { id: string; title: string; author: string | null; imageUrl: string | null; feedUrl: string; episodeCount: number; followerCount: number; following: boolean }
export interface Podcast extends Omit<PodcastSummary, "episodeCount"> { description: string | null; siteUrl: string | null }
export type JobStatus = "none" | "queued" | "running" | "done" | "failed";
export interface Episode { id: string; title: string; description: string | null; audioUrl: string; durationSec: number | null; publishedAt: string | null; transcriptStatus: JobStatus; source?: "rss" | "youtube" }
export interface ImportResult {
  kind: "rss" | "spotify" | "youtube";
  podcast: { id: string; title: string };
  episodesImported?: number;
  episodeId?: string;
  experimental?: boolean;
}
export interface Segment { start: number; end: number; text: string }
export interface TranscriptResponse {
  job: { status: JobStatus; progress: string | null; attempts: number; error: string | null };
  transcript: { language: string | null; model: string; segments: Segment[]; audioSeconds: number | null; processingMs: number | null } | null;
}

export function formatTimestamp(sec: number): string {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDuration(sec: number | null): string {
  if (sec == null) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export interface Clip {
  id: string;
  episodeId: string;
  startSec: number;
  endSec: number;
  title: string;
  summary: string;
  topics: string[];
  score: number;
  captions: Segment[];
  /** Relative to the API, e.g. /media/<uuid>.mp3 */
  audioUrl: string;
  /** Source language of the clip (from the transcript); null when unknown or unsupported for dubbing. Absent on episode clip lists. */
  language?: DubLanguage | null;
  /** Finished dubs. Absent on episode clip lists. */
  dubs?: { language: DubLanguage; audioUrl: string }[];
}
export type DubLanguage = "en" | "es";
export const LANGUAGE_LABEL: Record<DubLanguage, string> = { en: "English", es: "Español" };
export const LANGUAGE_NAME: Record<DubLanguage, string> = { en: "English", es: "Spanish" };
export interface ClipDub {
  language: DubLanguage;
  status: JobStatus;
  progress: string | null;
  error: string | null;
  title: string | null;
  summary: string | null;
  captions: Segment[] | null;
  audioUrl: string | null;
}
export interface ClipsResponse {
  job: TranscriptResponse["job"];
  clips: Clip[];
}

export interface FeedClip extends Clip {
  createdAt: string;
  likeCount: number;
  liked: boolean;
  saved: boolean;
  episode: { id: string; title: string; audioUrl: string };
  podcast: { id: string; title: string; imageUrl: string | null };
}
export interface FeedPage {
  clips: FeedClip[];
  nextCursor: string | null;
}
export interface Moment {
  episodeId: string;
  episodeTitle: string;
  podcastId: string;
  podcastTitle: string;
  /** Full episode audio; open it at #t=<start>. */
  audioUrl: string;
  start: number;
  /** Contains <mark>…</mark> around matches; everything else is plain text. */
  snippet: string;
}
export interface SearchResponse {
  clips: FeedClip[];
  moments: Moment[];
}
