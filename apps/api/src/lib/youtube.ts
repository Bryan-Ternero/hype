import { execFile } from "node:child_process";
import { rename, stat } from "node:fs/promises";
import { PermanentJobError } from "../queue/worker.js";

/** Runs yt-dlp with the given args and resolves with stdout. Injectable so tests never spawn a process. */
export type YtDlpRunner = (args: string[], opts?: { timeoutMs?: number }) => Promise<string>;

export class YtDlpError extends Error {
  constructor(
    message: string,
    public readonly stderr: string,
    public readonly kind: "missing" | "timeout" | "failed",
  ) {
    super(message);
  }
}

export const YOUTUBE_BLOCKED_MESSAGE = "YouTube blocked the download from this server (experimental feature)";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export const isVideoId = (id: string) => VIDEO_ID.test(id);
export const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

/** Returns the video id when `raw` is exactly a canonical watch URL produced by `watchUrl`, else null. */
export function videoIdFromWatchUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "www.youtube.com" || url.pathname !== "/watch") return null;
  const id = url.searchParams.get("v");
  return id && isVideoId(id) ? id : null;
}

/** Real runner: execFile (no shell), bounded output and time. */
export function execYtDlp(binary: string): YtDlpRunner {
  return (args, opts = {}) =>
    new Promise((resolve, reject) => {
      execFile(binary, args, { timeout: opts.timeoutMs ?? 60_000, maxBuffer: 50 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        if (e.code === "ENOENT") return reject(new YtDlpError("yt-dlp is not installed", "", "missing"));
        if (e.killed) return reject(new YtDlpError("yt-dlp timed out", String(stderr), "timeout"));
        reject(new YtDlpError("yt-dlp failed", String(stderr), "failed"));
      });
    });
}

export const isBlockedByYouTube = (stderr: string) =>
  /sign in to confirm|not a bot|http error 429|too many requests|login_required|try again later|--cookies/i.test(stderr);
export const isUnavailableOnYouTube = (stderr: string) => /private video|video unavailable|not available|removed|terminated|members-only/i.test(stderr);

export const YOUTUBE_IMPORT_BLOCKED_MESSAGE = "YouTube blocked this server (experimental feature). Try again later or use an RSS/Spotify link";
export const YOUTUBE_UNAVAILABLE_MESSAGE = "This YouTube video is unavailable";
const STDERR_TAIL = 1000;
export type YtDlpLog = (msg: string, fields: { stderrTail: string; kind: string }) => void;

export interface YouTubeVideo {
  videoId: string;
  title: string;
  channelId: string;
  channelName: string;
  durationSec: number | null;
  publishedAt: Date | null;
  thumbnail: string | null;
  description: string | null;
}

export class YouTubeLookupError extends Error {
  constructor(
    message: string,
    public readonly status: 422 | 503,
  ) {
    super(message);
  }
}

/** Reads single-video metadata with yt-dlp (never a playlist). */
export async function fetchYouTubeVideo(run: YtDlpRunner, videoId: string, log?: YtDlpLog): Promise<YouTubeVideo> {
  if (!isVideoId(videoId)) throw new YouTubeLookupError("Invalid YouTube video id", 422);
  let stdout: string;
  try {
    stdout = await run(["--dump-single-json", "--no-playlist", "--no-warnings", "--", watchUrl(videoId)], { timeoutMs: 60_000 });
  } catch (err) {
    if (err instanceof YtDlpError) {
      log?.("yt-dlp metadata failed", { stderrTail: err.stderr.slice(-STDERR_TAIL), kind: err.kind });
      if (err.kind === "missing") throw new YouTubeLookupError("YouTube import is not available on this server (yt-dlp is not installed)", 503);
      if (isBlockedByYouTube(err.stderr)) throw new YouTubeLookupError(YOUTUBE_IMPORT_BLOCKED_MESSAGE, 422);
      if (isUnavailableOnYouTube(err.stderr)) throw new YouTubeLookupError(YOUTUBE_UNAVAILABLE_MESSAGE, 422);
    }
    throw new YouTubeLookupError("Could not read this YouTube video", 422);
  }
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    throw new YouTubeLookupError("Could not read this YouTube video", 422);
  }
  const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);
  const channelId = str(data.channel_id);
  const title = str(data.title);
  if (data.id !== videoId || !title || !channelId || !/^[A-Za-z0-9_-]{1,64}$/.test(channelId)) {
    throw new YouTubeLookupError("Could not read this YouTube video", 422);
  }
  if (data.is_live === true) throw new YouTubeLookupError("Live streams cannot be imported", 422);
  const thumb = str(data.thumbnail);
  const upload = str(data.upload_date);
  const published =
    typeof data.timestamp === "number"
      ? new Date(data.timestamp * 1000)
      : upload && /^\d{8}$/.test(upload)
        ? new Date(`${upload.slice(0, 4)}-${upload.slice(4, 6)}-${upload.slice(6, 8)}T00:00:00Z`)
        : null;
  return {
    videoId,
    title,
    channelId,
    channelName: str(data.channel) ?? str(data.uploader) ?? "YouTube channel",
    durationSec: typeof data.duration === "number" && Number.isFinite(data.duration) ? Math.round(data.duration) : null,
    publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
    thumbnail: thumb && /^https?:\/\//.test(thumb) ? thumb : null,
    description: str(data.description)?.slice(0, 2000) ?? null,
  };
}

export type DownloadYouTube = (videoUrl: string, dest: string) => Promise<void>;

const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

/** Downloads the audio of one YouTube video to `dest` (mp3 content) using yt-dlp. */
export function makeDownloadYouTube(run: YtDlpRunner): DownloadYouTube {
  return async (videoUrl, dest) => {
    const id = videoIdFromWatchUrl(videoUrl);
    if (!id) throw new PermanentJobError("Not a valid YouTube video URL");
    try {
      await run(
        [
          "-f", "bestaudio", "-x", "--audio-format", "mp3", "--no-playlist", "--no-warnings",
          "--max-filesize", "300M", "-o", `${dest}.%(ext)s`, "--", watchUrl(id),
        ],
        { timeoutMs: DOWNLOAD_TIMEOUT_MS },
      );
    } catch (err) {
      if (err instanceof YtDlpError) {
        if (err.kind === "missing") throw new PermanentJobError("YouTube download is not available on this server (yt-dlp is not installed)");
        if (isBlockedByYouTube(err.stderr)) throw new PermanentJobError(YOUTUBE_BLOCKED_MESSAGE);
        if (err.kind === "timeout") throw new Error("YouTube download timed out");
        if (isUnavailableOnYouTube(err.stderr)) {
          throw new PermanentJobError("This YouTube video is unavailable");
        }
      }
      throw err;
    }
    const produced = `${dest}.mp3`;
    try {
      await stat(produced);
    } catch {
      throw new PermanentJobError("YouTube audio could not be downloaded (it may be too large, over 300 MB)");
    }
    await rename(produced, dest);
  };
}
