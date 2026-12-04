import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PermanentJobError } from "../queue/worker.js";

const run = promisify(execFile);
const RATE = 44100;

export interface AssembleOptions {
  segments: { wav: string; tempo: number; padBefore: number }[];
  /** The output is padded with silence up to this length. */
  totalDuration: number;
  dest: string;
  /** Original clip audio mixed under the voice at `volume` (e.g. 0.1). */
  original?: { path: string; volume: number };
}

const MONO = `aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=mono`;

/** Concatenates the segment WAVs (with silence and `atempo`) into one mono 96 kbps MP3. */
export async function assembleDub(opts: AssembleOptions): Promise<void> {
  const inputs: string[] = [];
  const filters: string[] = [];
  const parts: string[] = [];
  opts.segments.forEach((s, i) => {
    inputs.push("-i", s.wav);
    if (s.padBefore >= 0.005) {
      filters.push(`anullsrc=r=${RATE}:cl=mono:d=${s.padBefore.toFixed(3)}[p${i}]`);
      parts.push(`[p${i}]`);
    }
    filters.push(`[${i}:a]${MONO}${s.tempo > 1.0005 ? `,atempo=${s.tempo.toFixed(4)}` : ""}[a${i}]`);
    parts.push(`[a${i}]`);
  });
  const total = opts.totalDuration.toFixed(3);
  filters.push(`${parts.join("")}concat=n=${parts.length}:v=0:a=1,apad=whole_dur=${total}[voice]`);
  let out = "[voice]";
  if (opts.original) {
    inputs.push("-i", opts.original.path);
    const n = opts.segments.length;
    filters.push(`[${n}:a]volume=${opts.original.volume},${MONO},apad=whole_dur=${total}[bg]`);
    filters.push(`[voice][bg]amix=inputs=2:duration=longest:normalize=0[mix]`);
    out = "[mix]";
  }
  try {
    await run(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-filter_complex", filters.join(";"), "-map", out, "-t", total, "-ac", "1", "-b:a", "96k", opts.dest],
      { maxBuffer: 10 * 1024 * 1024 },
    );
  } catch (err) {
    throw new PermanentJobError(`ffmpeg could not build the dubbed audio: ${(err as Error).message.split("\n").slice(-2).join(" ")}`);
  }
}
