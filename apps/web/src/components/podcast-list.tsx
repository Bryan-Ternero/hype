"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, type PodcastSummary } from "@/lib/api";

export function PodcastList() {
  const [podcasts, setPodcasts] = useState<PodcastSummary[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(
    () => api<{ podcasts: PodcastSummary[] }>("/podcasts").then((r) => setPodcasts(r.podcasts), () => setLoadError(true)),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-black">Podcasts</h1>
        <Link href="/import" className="text-sm text-fuchsia-400 hover:underline">Import a podcast</Link>
      </div>
      {loadError && <p className="text-red-400">Could not load podcasts. Is the API running?</p>}
      {podcasts?.length === 0 && <p className="text-white/60">No podcasts yet. Import the first one.</p>}
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {podcasts?.map((p) => (
          <li key={p.id}>
            <Link href={`/podcasts/${p.id}`} className="group block">
              {p.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- remote covers from arbitrary hosts
                <img src={p.imageUrl} alt="" className="aspect-square w-full rounded-xl object-cover transition group-hover:opacity-80" />
              ) : (
                <div className="aspect-square w-full rounded-xl bg-gradient-to-br from-fuchsia-700 to-indigo-800" />
              )}
              <p className="mt-2 font-medium leading-tight">{p.title}</p>
              <p className="text-sm text-white/50">
                {p.author ? `${p.author} · ` : ""}
                {p.episodeCount} episodes · {p.followerCount} followers
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
