import { z } from "zod";
import type { TranscriptSegment } from "../db/schema.js";

export const MIN_CLIP_SEC = 20;
export const MAX_CLIP_SEC = 75;
export const MAX_CLIPS = 5;
export const MAX_PROMPT_CHARS = 100_000;

/** What the LLM must return. Anything else is treated as a (retryable) bad response. */
export const llmOutputSchema = z.object({
  highlights: z.array(
    z.object({
      start: z.number().min(0),
      end: z.number().min(0),
      title: z.string().trim().min(1).max(200),
      summary: z.string().trim().min(1).max(1000),
      topics: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
      score: z.number().min(0).max(10),
    }),
  ),
});
export type Candidate = z.infer<typeof llmOutputSchema>["highlights"][number];

export const SYSTEM_PROMPT = `You are an editor who finds the most engaging moments of a podcast episode for short social clips.
You receive the transcript as lines "[start-end] text" with times in seconds.
Pick up to 8 self-contained moments (a strong claim, a story, a funny or surprising exchange) that make sense without context.
Each moment must last between ${MIN_CLIP_SEC + 10} and ${MAX_CLIP_SEC - 15} seconds and start and end on sentence boundaries.
Answer with a JSON object only: {"highlights":[{"start":number,"end":number,"title":string,"summary":string,"topics":string[],"score":number}]}
"start" and "end" are seconds taken from the transcript, "title" is a catchy headline (max 80 characters), "summary" is one sentence, "score" is 0-10 (10 = most engaging).`;

/** Timestamped transcript for the LLM, capped so very long episodes fit the context window. */
export function buildTranscriptPrompt(segments: TranscriptSegment[], maxChars = MAX_PROMPT_CHARS): string {
  const lines: string[] = [];
  let size = 0;
  for (const s of segments) {
    const line = `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text}`;
    if (size + line.length + 1 > maxChars) break;
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n");
}

export interface Highlight extends Candidate {}

/**
 * Turns LLM proposals into clips that can actually be cut cleanly:
 * - start/end snap to the nearest segment boundaries, so a clip never starts or ends mid-sentence
 *   and its captions match the audio exactly;
 * - clips longer than 75 s are trimmed back to the last boundary that fits, shorter than 20 s are dropped;
 * - overlapping clips are removed, the higher score wins;
 * - the top 5 by score are returned.
 */
export function selectHighlights(candidates: Candidate[], segments: TranscriptSegment[]): Highlight[] {
  if (segments.length === 0) return [];
  const snapped: Highlight[] = [];
  for (const c of candidates) {
    const start = nearest(segments.map((s) => s.start), c.start);
    const endIdx = nearestIndex(segments.map((s) => s.end), c.end);
    let end = segments[endIdx].end;
    if (end - start > MAX_CLIP_SEC) {
      const fits = segments.map((s) => s.end).filter((e) => e > start && e - start <= MAX_CLIP_SEC);
      if (fits.length === 0) continue;
      end = Math.max(...fits);
    }
    if (end - start < MIN_CLIP_SEC) continue;
    snapped.push({ ...c, start, end });
  }

  const accepted: Highlight[] = [];
  for (const c of [...snapped].sort((a, b) => b.score - a.score || a.start - b.start)) {
    if (accepted.some((a) => c.start < a.end && c.end > a.start)) continue;
    accepted.push(c);
    if (accepted.length === MAX_CLIPS) break;
  }
  return accepted;
}

function nearestIndex(values: number[], target: number): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if (Math.abs(values[i] - target) < Math.abs(values[best] - target)) best = i;
  }
  return best;
}
const nearest = (values: number[], target: number) => values[nearestIndex(values, target)];

/** Segments inside [start, end], with times rebased so 0 is the start of the clip. */
export function rebaseCaptions(segments: TranscriptSegment[], start: number, end: number): TranscriptSegment[] {
  const round = (n: number) => Math.round(n * 100) / 100;
  return segments
    .filter((s) => s.end > start && s.start < end && s.text.length > 0)
    .map((s) => ({ start: round(Math.max(0, s.start - start)), end: round(Math.min(end, s.end) - start), text: s.text }));
}
