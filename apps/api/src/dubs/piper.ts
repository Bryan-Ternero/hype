import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { PermanentJobError } from "../queue/worker.js";
import type { DubLanguage } from "./lang.js";

export const PIPER_MISSING = "Dubbing is not available on this server (Piper TTS missing)";

/** Piper voices (https://huggingface.co/rhasspy/piper-voices). */
export const PIPER_VOICES: Record<DubLanguage, string> = {
  es: "es_ES-davefx-medium",
  en: "en_US-lessac-medium",
};

export interface Tts {
  /** Name of the voice used for a language (stored with the dub). */
  voice(lang: DubLanguage): string;
  /** Synthesizes `text` into the WAV file `outWav`. */
  synthesize(text: string, lang: DubLanguage, outWav: string): Promise<void>;
}

/** Text-to-speech with the Piper CLI (MIT licensed). One process per segment keeps memory low. */
export function piperTts(opts: { piperPath: string; voicesDir: string }): Tts {
  return {
    voice: (lang) => PIPER_VOICES[lang],
    async synthesize(text, lang, outWav) {
      const model = join(opts.voicesDir, `${PIPER_VOICES[lang]}.onnx`);
      try {
        await access(model);
        await access(`${model}.json`);
      } catch {
        throw new PermanentJobError(PIPER_MISSING);
      }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(opts.piperPath, ["--quiet", "--model", model, "--output_file", outWav], { stdio: ["pipe", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-500)));
        const timer = setTimeout(() => child.kill(), 120_000);
        child.on("error", (err: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          reject(err.code === "ENOENT" || err.code === "EACCES" ? new PermanentJobError(PIPER_MISSING) : err);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          code === 0 ? resolve() : reject(new Error(`Piper exited with code ${code}: ${stderr.trim()}`));
        });
        child.stdin.on("error", () => {});
        child.stdin.end(`${text.replace(/\s+/g, " ").trim()}\n`);
      });
    },
  };
}
