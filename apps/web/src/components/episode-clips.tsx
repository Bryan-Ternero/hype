"use client";
import { useEffect, useState } from "react";
import { api, API_URL, formatTimestamp, type Clip, type ClipsResponse, type Episode } from "@/lib/api";

/** AI highlights of an episode: job status while they are generated, then one card per clip. */
export function EpisodeClips({ episode }: { episode: Episode }) {
  const [data, setData] = useState<ClipsResponse | null>(null);
  const status = data?.job.status;

  // Load once, then poll while the highlights job is queued or running.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      api<ClipsResponse>(`/episodes/${episode.id}/clips`)
        .then((r) => {
          if (cancelled) return;
          setData(r);
          if (r.job.status === "queued" || r.job.status === "running") timer = setTimeout(load, 2500);
        })
        .catch(() => {});
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [episode.id]);

  if (!data || status === "none") return null;
  if (status === "queued" || status === "running") {
    return (
      <p className="mt-3 animate-pulse text-xs text-fuchsia-300">
        {status === "queued" ? "Highlights queued…" : "Finding highlights…"}
        {data.job.progress ? ` (${data.job.progress})` : ""}
      </p>
    );
  }
  if (status === "failed") return <p className="mt-3 text-xs text-red-400">Highlights failed: {data.job.error}</p>;
  if (data.clips.length === 0) return <p className="mt-3 text-xs text-white/40">No highlights found for this episode.</p>;

  return (
    <div className="mt-3 space-y-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-white/50">Highlights</h3>
      {data.clips.map((c) => (
        <ClipCard key={c.id} clip={c} episode={episode} />
      ))}
    </div>
  );
}

function ClipCard({ clip, episode }: { clip: Clip; episode: Episode }) {
  const [time, setTime] = useState(0);
  const activeIndex = clip.captions.findIndex((s) => time >= s.start && time < s.end);
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-3">
      <p className="font-medium">{clip.title}</p>
      <p className="text-xs text-white/40">
        {formatTimestamp(clip.startSec)} – {formatTimestamp(clip.endSec)} · {Math.round(clip.endSec - clip.startSec)} s
        {clip.topics.length > 0 && ` · ${clip.topics.join(", ")}`}
      </p>
      <p className="mt-1 text-sm text-white/70">{clip.summary}</p>
      <audio
        src={`${API_URL}${clip.audioUrl}`}
        controls
        preload="none"
        className="mt-2 w-full"
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onEnded={() => setTime(0)}
      />
      <p className="mt-2 text-sm leading-relaxed">
        {clip.captions.map((s, i) => (
          <span key={i} className={i === activeIndex ? "rounded bg-fuchsia-500/30 text-white" : "text-white/50"}>
            {s.text}{" "}
          </span>
        ))}
      </p>
      <a
        href={`${episode.audioUrl}#t=${Math.floor(clip.startSec)}`}
        target="_blank"
        rel="noreferrer"
        className="mt-2 inline-block text-xs text-fuchsia-400 hover:underline"
      >
        Listen to the full episode from {formatTimestamp(clip.startSec)}
      </a>
    </div>
  );
}
