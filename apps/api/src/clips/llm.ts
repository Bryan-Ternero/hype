import { PermanentJobError } from "../queue/worker.js";

export interface Llm {
  model: string;
  /** Returns the raw text of the model's answer (expected to be a JSON object). */
  complete(prompt: { system: string; user: string }): Promise<string>;
}

export const notConfiguredLlm: Llm = {
  model: "none",
  complete: async () => {
    throw new PermanentJobError("Highlights are not configured: set LLM_API_KEY");
  },
};

/** Any OpenAI-compatible `/chat/completions` endpoint, asked for a JSON object. */
export function openAiCompatibleLlm(opts: { apiKey: string; baseUrl: string; model: string }): Llm {
  return {
    model: opts.model,
    async complete({ system, user }) {
      const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: opts.model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(3 * 60_000),
      });
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 300);
        const message = `LLM API error ${res.status}: ${detail}`;
        // Auth and bad-request errors will not fix themselves; 429/5xx are retried.
        throw res.status === 400 || res.status === 401 || res.status === 403 ? new PermanentJobError(message) : new Error(message);
      }
      const body = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
      return body.choices?.[0]?.message?.content ?? "";
    },
  };
}
