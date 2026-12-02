import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PermanentJobError } from "../queue/worker.js";

const run = promisify(execFile);
const FADE_SEC = 0.25;

/** Cuts [startSec, endSec] of `input` into a mono 96 kbps MP3 with a short fade in/out. */
export async function cutClip(input: string, startSec: number, endSec: number, dest: string): Promise<void> {
  const duration = endSec - startSec;
  const fade = Math.min(FADE_SEC, duration / 4);
  try {
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-i", input,
      "-ss", String(startSec), "-to", String(endSec),
      "-vn", "-ac", "1", "-b:a", "96k",
      "-af", `afade=t=in:d=${fade},afade=t=out:st=${(duration - fade).toFixed(3)}:d=${fade}`,
      dest,
    ]);
  } catch (err) {
    throw new PermanentJobError(`ffmpeg could not cut the clip: ${(err as Error).message.split("\n").slice(-2).join(" ")}`);
  }
}
