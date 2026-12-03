"use client";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, formatDuration, type Episode, type Podcast } from "@/lib/api";
import { FollowButton } from "./follow-button";
import { EpisodeTranscript } from "./episode-transcript";
import { useUser } from "./use-user";

export function PodcastDetail({ id }: { id: string }) {
  const [podcast, setPodcast] = useState<Podcast | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { user } = useUser();
  const highlightId = useSearchParams().get("episode");

  const loadPage = useCallback(
    async (offset: number) => {
      const r = await api<{ episodes: Episode[]; nextOffset: number | null }>(
        `/podcasts/${id}/episodes?limit=20&offset=${offset}`,
      );
      setEpisodes((prev) => (offset === 0 ? r.episodes : [...prev, ...r.episodes]));
      setNextOffset(r.nextOffset);
    },
    [id],
  );

  useEffect(() => {
    api<{ podcast: Podcast }>(`/podcasts/${id}`)
      .then((r) => setPodcast(r.podcast))
      .then(() => loadPage(0))
      .catch((err: Error) => setError(err.message));
  }, [id, loadPage]);

  const scrolled = episodes.some((e) => e.id === highlightId);
  useEffect(() => {
    if (scrolled && highlightId) document.getElementById(`episode-${highlightId}`)?.scrollIntoView({ block: "center" });
  }, [scrolled, highlightId]);

  if (error) return <p className="mx-auto max-w-4xl px-4 py-10 text-red-400">{error}</p>;
  if (!podcast) return <p className="mx-auto max-w-4xl px-4 py-10 text-white/60">Loading…</p>;

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <header className="mb-8 flex gap-6">
        {podcast.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- remote covers from arbitrary hosts
          <img src={podcast.imageUrl} alt="" className="h-36 w-36 rounded-xl object-cover" />
        )}
        <div>
          <h1 className="text-3xl font-black">{podcast.title}</h1>
          <p className="text-white/60">{podcast.author}</p>
          <p className="mt-2 line-clamp-3 text-sm text-white/70">{podcast.description}</p>
          {user !== undefined && (
            <FollowButton
              key={String(!!user)}
              podcastId={podcast.id}
              initialFollowing={podcast.following}
              initialCount={podcast.followerCount}
              loggedIn={!!user}
            />
          )}
        </div>
      </header>
      {episodes.length === 0 && <p className="text-white/60">This feed has no playable episodes.</p>}
      <ul className="divide-y divide-white/10">
        {episodes.map((e) => (
          <li
            key={e.id}
            id={`episode-${e.id}`}
            className={`py-4 ${e.id === highlightId ? "-mx-3 rounded-lg bg-fuchsia-500/10 px-3 ring-1 ring-fuchsia-500/50" : ""}`}
          >
            <p className="font-medium">{e.title}</p>
            <p className="text-sm text-white/50">
              <span className="mr-2 rounded bg-white/10 px-1.5 py-0.5 text-xs uppercase tracking-wide text-white/70">
                {e.source === "youtube" ? "YouTube" : "RSS"}
              </span>
              {e.publishedAt && new Date(e.publishedAt).toLocaleDateString()}
              {e.durationSec != null && ` · ${formatDuration(e.durationSec)}`}
            </p>
            {e.description && <p className="mt-1 line-clamp-2 text-sm text-white/70">{e.description}</p>}
            <EpisodeTranscript episode={e} canTranscribe={!!user} />
          </li>
        ))}
      </ul>
      {nextOffset != null && (
        <button
          onClick={() => loadPage(nextOffset).catch((err: Error) => setError(err.message))}
          className="mt-6 rounded-lg border border-white/15 px-4 py-2 text-sm hover:bg-white/5"
        >
          Load more
        </button>
      )}
    </div>
  );
}
