"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { EpisodeClips } from "./episode-clips";
import { api, ApiError, formatTimestamp, type Episode, type JobStatus, type TranscriptResponse } from "@/lib/api";

const LABEL: Record<JobStatus, string> = {
  none: "Transcribe",
  queued: "Queued…",
  running: "Transcribing…",
  done: "Transcript",
  failed: "Retry transcription",
};

/** Transcribe button, live job status (polling) and a seekable transcript for one episode. */
export function EpisodeTranscript({ episode, canTranscribe }: { episode: Episode; canTranscribe: boolean }) {
  const [status, setStatus] = useState<JobStatus>(episode.transcriptStatus);
  const [data, setData] = useState<TranscriptResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);

  const refresh = useCallback(async () => {
    const r = await api<TranscriptResponse>(`/episodes/${episode.id}/transcript`);
    setData(r);
    setStatus(r.job.status);
    return r.job.status;
  }, [episode.id]);

  // Poll while the job is in flight.
  useEffect(() => {
    if (status !== "queued" && status !== "running") return;
    const t = setInterval(() => refresh().catch(() => {}), 2500);
    return () => clearInterval(t);
  }, [status, refresh]);

  async function onClick() {
    setError(null);
    if (status === "done") {
      if (!data) await refresh();
      setOpen((o) => !o);
      return;
    }
    if (status === "queued" || status === "running") return;
    try {
      const r = await api<{ job: TranscriptResponse["job"] }>(`/episodes/${episode.id}/transcribe`, { method: "POST" });
      setStatus(r.job.status);
      setOpen(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "Log in to transcribe." : "Could not queue the transcription.");
    }
  }

  function seek(sec: number) {
    if (!audio.current) return;
    audio.current.currentTime = sec;
    void audio.current.play();
  }

  const inFlight = status === "queued" || status === "running";
  const show = canTranscribe || status === "done";

  return (
    <div className="mt-2">
      {show && (
        <button
          onClick={onClick}
          disabled={inFlight}
          className={`rounded-full px-3 py-1 text-xs font-medium ${
            status === "done" ? "bg-emerald-600/20 text-emerald-300" : "bg-fuchsia-600/20 text-fuchsia-300"
          } hover:opacity-80 disabled:animate-pulse`}
        >
          {LABEL[status]}
          {inFlight && data?.job.progress ? ` (${data.job.progress})` : ""}
        </button>
      )}
      {status === "done" && <EpisodeClips episode={episode} />}
      {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
      {status === "failed" && data?.job.error && <p className="mt-1 text-xs text-red-400">{data.job.error}</p>}

      {open && status === "done" && data?.transcript && (
        <div className="mt-3 rounded-xl border border-white/10 bg-white/5 p-3">
          <audio ref={audio} src={episode.audioUrl} controls preload="none" className="mb-3 w-full" />
          <p className="mb-2 text-xs text-white/40">
            {data.transcript.model}
            {data.transcript.language && ` · ${data.transcript.language}`}
            {data.transcript.audioSeconds != null && data.transcript.processingMs != null &&
              ` · ${Math.round(data.transcript.audioSeconds / 60)} min transcribed in ${Math.round(data.transcript.processingMs / 1000)} s`}
          </p>
          <ol className="max-h-80 space-y-1 overflow-y-auto text-sm">
            {data.transcript.segments.map((s, i) => (
              <li key={i} className="flex gap-3">
                <button onClick={() => seek(s.start)} className="shrink-0 font-mono text-xs text-fuchsia-400 hover:underline">
                  {formatTimestamp(s.start)}
                </button>
                <span className="text-white/80">{s.text}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
