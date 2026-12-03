import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { assertPublicHttpUrl } from "../lib/rss.js";
import { videoIdFromWatchUrl, type DownloadYouTube } from "../lib/youtube.js";
import { PermanentJobError } from "../queue/worker.js";

const run = promisify(execFile);
const MAX_AUDIO_BYTES = 600 * 1024 * 1024;

/** Downloads a public audio file (SSRF-guarded on every redirect hop, size-capped). */
export async function downloadAudio(rawUrl: string, dest: string): Promise<void> {
  let url = new URL(rawUrl);
  let res: Response | undefined;
  for (let hop = 0; hop <= 10; hop++) {
    try {
      await assertPublicHttpUrl(url);
    } catch {
      throw new PermanentJobError("Audio URL is not allowed");
    }
    res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10 * 60_000), headers: { "user-agent": "HypeBot/0.1" } });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) break;
    url = new URL(location, url);
  }
  if (!res || !res.ok || !res.body) {
    const message =
      res && res.status >= 300 && res.status < 400 ? "Audio download failed (too many redirects)" : `Audio download failed (HTTP ${res?.status ?? "?"})`;
    // 4xx will not fix itself; 5xx and network errors are retried.
    throw res && res.status >= 400 && res.status < 500 ? new PermanentJobError(message) : new Error(message);
  }
  let bytes = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      cb(bytes > MAX_AUDIO_BYTES ? new PermanentJobError("Audio file is too large") : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as never), limit, createWriteStream(dest));
}

/** Downloads episode audio: YouTube watch URLs go through yt-dlp, everything else through the SSRF-guarded HTTP download. */
export function downloadSource(
  deps: { download: (url: string, dest: string) => Promise<void>; downloadYouTube?: DownloadYouTube },
  url: string,
  dest: string,
): Promise<void> {
  if (videoIdFromWatchUrl(url)) {
    if (!deps.downloadYouTube) throw new PermanentJobError("YouTube download is not configured");
    return deps.downloadYouTube(url, dest);
  }
  return deps.download(url, dest);
}

export interface AudioChunk {
  path: string;
  offsetSec: number;
}

/**
 * Re-encodes to 16 kHz mono 32 kbps MP3 (what Whisper needs) and splits into chunks so each
 * stays well under the 25 MB upload limit of hosted Whisper APIs (10 min ≈ 2.4 MB).
 */
export async function splitAudio(input: string, outDir: string, chunkSec = 600): Promise<AudioChunk[]> {
  try {
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-i", input,
      "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
      "-f", "segment", "-segment_time", String(chunkSec), "-reset_timestamps", "1",
      join(outDir, "chunk-%04d.mp3"),
    ]);
  } catch (err) {
    throw new PermanentJobError(`ffmpeg could not decode the audio: ${(err as Error).message.split("\n").slice(-2).join(" ")}`);
  }
  const files = (await readdir(outDir)).filter((f) => f.startsWith("chunk-")).sort();
  const chunks: AudioChunk[] = [];
  let offset = 0;
  for (const f of files) {
    const path = join(outDir, f);
    chunks.push({ path, offsetSec: offset });
    offset += await probeDuration(path);
  }
  return chunks;
}

export async function probeDuration(path: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
  return Number.parseFloat(stdout.trim()) || 0;
}
