"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, formatTimestamp, type FeedClip } from "@/lib/api";
import { ClipPlayer } from "./clip-player";
import { ShareButton } from "./share-button";

type Toggle = { liked: boolean; saved: boolean; likeCount: number };

/** A clip in the social feed: player with live captions, like/save toggles and a link to the exact second of the episode. */
export function ClipCard({ clip, loggedIn }: { clip: FeedClip; loggedIn: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<Toggle>({ liked: clip.liked, saved: clip.saved, likeCount: clip.likeCount });
  const [error, setError] = useState<string | null>(null);

  /** Optimistic: flips the UI at once, rolls back if the request fails. */
  async function toggle(kind: "like" | "save") {
    if (!loggedIn) return router.push("/login");
    const key = kind === "like" ? "liked" : "saved";
    const before = state;
    const next = !before[key];
    setError(null);
    setState({ ...before, [key]: next, likeCount: kind === "like" ? before.likeCount + (next ? 1 : -1) : before.likeCount });
    try {
      const r = await api<{ likeCount: number }>(`/clips/${clip.id}/${kind}`, { method: next ? "PUT" : "DELETE" });
      setState((s) => ({ ...s, likeCount: r.likeCount }));
    } catch {
      setState(before);
      setError(`Could not ${kind} this clip.`);
    }
  }

  return (
    <article className="rounded-2xl border border-white/10 bg-white/5 p-4">
      <Link href={`/podcasts/${clip.podcast.id}`} className="flex items-center gap-2 text-sm text-white/60 hover:text-white">
        {clip.podcast.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- remote covers from arbitrary hosts
          <img src={clip.podcast.imageUrl} alt="" className="h-6 w-6 rounded object-cover" />
        )}
        <span>{clip.podcast.title}</span>
        <span className="text-white/30">· {clip.episode.title}</span>
      </Link>
      <h3 className="mt-2 text-lg font-bold leading-tight">{clip.title}</h3>
      <p className="mt-1 text-sm text-white/70">{clip.summary}</p>
      <ClipPlayer audioUrl={clip.audioUrl} captions={clip.captions} />
      <div className="mt-3 flex items-center gap-4 text-sm">
        <button
          onClick={() => toggle("like")}
          aria-pressed={state.liked}
          className={state.liked ? "font-medium text-fuchsia-400" : "text-white/60 hover:text-white"}
        >
          {state.liked ? "♥" : "♡"} {state.likeCount}
        </button>
        <button
          onClick={() => toggle("save")}
          aria-pressed={state.saved}
          className={state.saved ? "font-medium text-fuchsia-400" : "text-white/60 hover:text-white"}
        >
          {state.saved ? "Saved" : "Save"}
        </button>
        <ShareButton clipId={clip.id} title={clip.title} />
        <a
          href={`${clip.episode.audioUrl}#t=${Math.floor(clip.startSec)}`}
          target="_blank"
          rel="noreferrer"
          className="ml-auto text-xs text-fuchsia-400 hover:underline"
        >
          Full episode from {formatTimestamp(clip.startSec)}
        </a>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {error}
        </p>
      )}
    </article>
  );
}
