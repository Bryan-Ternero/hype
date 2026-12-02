import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { TranscriptSegment } from "../db/schema.js";
import { PermanentJobError } from "../queue/worker.js";

export interface ChunkTranscript {
  language: string | null;
  segments: TranscriptSegment[];
}

export interface Transcriber {
  model: string;
  transcribe(audioPath: string): Promise<ChunkTranscript>;
}

/**
 * Any OpenAI-compatible `/audio/transcriptions` endpoint:
 * OpenAI (`whisper-1`) or Groq (`whisper-large-v3-turbo`, base URL https://api.groq.com/openai/v1).
 */
export function openAiCompatibleTranscriber(opts: { apiKey: string; baseUrl: string; model: string }): Transcriber {
  return {
    model: opts.model,
    async transcribe(audioPath) {
      const form = new FormData();
      form.append("file", new Blob([await readFile(audioPath)], { type: "audio/mpeg" }), basename(audioPath));
      form.append("model", opts.model);
      form.append("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "segment");
      const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(5 * 60_000),
      });
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 300);
        const message = `Transcription API error ${res.status}: ${detail}`;
        // Auth and bad-request errors will not fix themselves; 429/5xx are retried.
        throw res.status === 400 || res.status === 401 || res.status === 403 ? new PermanentJobError(message) : new Error(message);
      }
      const body = (await res.json()) as { language?: string; segments?: { start: number; end: number; text: string }[] };
      return {
        language: body.language ?? null,
        segments: (body.segments ?? []).map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })),
      };
    },
  };
}
