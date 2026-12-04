import { cutClip } from "../clips/cut.js";
import { HIGHLIGHTS, highlightsHandler } from "../clips/highlights-job.js";
import { notConfiguredLlm, openAiCompatibleLlm } from "../clips/llm.js";
import { localStorage, type Storage } from "../clips/storage.js";
import { assembleDub } from "../dubs/audio.js";
import { DUB, dubHandler } from "../dubs/dub-job.js";
import { piperTts } from "../dubs/piper.js";
import type { Config } from "../config.js";
import { PermanentJobError } from "../queue/worker.js";
import { execYtDlp, makeDownloadYouTube } from "../lib/youtube.js";
import { downloadAudio, probeDuration, splitAudio } from "./audio.js";
import { TRANSCRIBE, transcribeHandler } from "./transcribe-job.js";
import { openAiCompatibleTranscriber, type Transcriber } from "./transcriber.js";

const notConfigured: Transcriber = {
  model: "none",
  transcribe: async () => {
    throw new PermanentJobError("Transcription is not configured: set TRANSCRIBE_API_KEY");
  },
};

/** Job handlers wired to the real download, ffmpeg and Whisper implementations. */
export function createHandlers(config: Config, storage: Storage = localStorage(config.storageDir)) {
  const downloadYouTube = makeDownloadYouTube(execYtDlp(config.ytdlpPath));
  const transcriber = config.transcribe.apiKey
    ? openAiCompatibleTranscriber({ apiKey: config.transcribe.apiKey, baseUrl: config.transcribe.baseUrl, model: config.transcribe.model })
    : notConfigured;
  const handler = transcribeHandler({ download: downloadAudio, downloadYouTube, split: (i, d) => splitAudio(i, d), duration: probeDuration, transcriber });
  const llm = config.llm.apiKey ? openAiCompatibleLlm({ apiKey: config.llm.apiKey, baseUrl: config.llm.baseUrl, model: config.llm.model }) : notConfiguredLlm;
  const highlights = highlightsHandler({ llm, download: downloadAudio, downloadYouTube, cut: cutClip, storage });
  const dub = dubHandler({
    llm,
    tts: piperTts({ piperPath: config.piperPath, voicesDir: config.piperVoicesDir }),
    storage,
    audio: { probeDuration, assemble: assembleDub },
    duckOriginal: config.dubDuckOriginal ? { volume: 0.1 } : null,
  });
  return {
    // Without an API key, fail before downloading hundreds of MB that cannot be transcribed.
    [TRANSCRIBE]: config.transcribe.apiKey ? handler : () => notConfigured.transcribe("").then(() => {}),
    // Same fail-fast rule: no LLM key, no work.
    [HIGHLIGHTS]: config.llm.apiKey ? highlights : () => notConfiguredLlm.complete({ system: "", user: "" }).then(() => {}),
    [DUB]: config.llm.apiKey
      ? dub
      : () => {
          throw new PermanentJobError("Dubbing is not configured: set LLM_API_KEY");
        },
  };
}
