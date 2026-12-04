import { z } from "zod";
import type { Llm } from "../clips/llm.js";
import type { TranscriptSegment } from "../db/schema.js";
import { LANGUAGE_NAME, type DubLanguage } from "./lang.js";

export const TRANSLATE_SYSTEM = `You translate short podcast clips so they can be dubbed with a synthetic voice.
You receive JSON: {sourceLanguage, targetLanguage, title, summary, segments:[{text, seconds}]}.
Rules:
- Translate title, summary and every segment into the target language as natural SPOKEN language, not literal word-for-word text.
- Keep proper names (people, brands, products, places) unchanged.
- Each translated segment must be short enough to be spoken in roughly the "seconds" of the original: condense or rephrase if needed, never add new information.
- Return exactly one translated string per input segment, in the same order (same count).
Answer ONLY with a JSON object: {"title": string, "summary": string, "segments": string[]}.`;

const translationSchema = z.object({
  title: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  segments: z.array(z.string().trim().min(1)),
});
export type Translation = z.infer<typeof translationSchema>;

/** Validates the LLM answer. Every failure is a plain (retryable) Error: a retry usually yields a valid answer. */
export function parseTranslation(raw: string, expectedSegments: number): Translation {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("LLM returned invalid JSON");
  }
  const result = translationSchema.safeParse(json);
  if (!result.success) throw new Error(`LLM returned JSON that does not match the expected shape: ${result.error.issues[0]?.message ?? "invalid"}`);
  if (result.data.segments.length !== expectedSegments) {
    throw new Error(`LLM returned ${result.data.segments.length} segments instead of ${expectedSegments}`);
  }
  return result.data;
}

/** One LLM call for title, summary and all caption segments. */
export async function translateClip(
  llm: Llm,
  input: { title: string; summary: string; captions: TranscriptSegment[]; from: DubLanguage; to: DubLanguage },
): Promise<Translation> {
  const user = JSON.stringify({
    sourceLanguage: LANGUAGE_NAME[input.from],
    targetLanguage: LANGUAGE_NAME[input.to],
    title: input.title,
    summary: input.summary,
    segments: input.captions.map((c) => ({ text: c.text, seconds: Math.round((c.end - c.start) * 10) / 10 })),
  });
  return parseTranslation(await llm.complete({ system: TRANSLATE_SYSTEM, user }), input.captions.length);
}
