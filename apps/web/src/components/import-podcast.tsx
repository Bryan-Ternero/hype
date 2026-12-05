"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError, type ImportResult } from "@/lib/api";
import { useUser } from "./use-user";

const EXAMPLES = [
  "https://feeds.example.com/podcast.xml",
  "https://open.spotify.com/show/…",
  "https://open.spotify.com/episode/…",
  "https://www.youtube.com/watch?v=…",
];

export function ImportPodcast() {
  const { user } = useUser();
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState(false);

  async function onImport(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setStatus(null);
    try {
      const r = await api<ImportResult>("/import", { method: "POST", body: JSON.stringify({ url: url.trim() }) });
      setUrl("");
      if (r.kind === "youtube" || r.episodeId) {
        // Single video / Spotify episode: open the podcast with that episode highlighted.
        router.push(`/podcasts/${r.podcast.id}${r.episodeId ? `?episode=${r.episodeId}` : ""}`);
        return;
      }
      setStatus({ kind: "ok", text: `Imported "${r.podcast.title}" with ${r.episodesImported ?? 0} episodes.` });
    } catch (err) {
      const text =
        err instanceof ApiError
          ? err.message === "Invalid input"
            ? "Paste a valid RSS, Spotify or YouTube link."
            : err.message
          : "Could not reach the server.";
      setStatus({ kind: "error", text });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <section className="mb-10">
        <h1 className="text-4xl font-black tracking-tight">Paste a link.</h1>
        <p className="mt-2 text-white/60">
          Paste a podcast RSS feed, a Spotify podcast or a YouTube video. Hype will turn it into short, shareable clips.
        </p>
        {user ? (
          <form onSubmit={onImport} className="mt-6 flex gap-2">
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              type="text"
              required
              placeholder="https://…"
              aria-label="Podcast or video link"
              className="flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2"
            />
            <button
              disabled={pending}
              className="rounded-lg bg-fuchsia-600 px-4 font-medium hover:bg-fuchsia-500 disabled:opacity-50"
            >
              {pending ? "Resolving link…" : "Import"}
            </button>
          </form>
        ) : user === null ? (
          <p className="mt-6 text-sm text-white/60">
            <Link href="/login" className="text-fuchsia-400 hover:underline">
              Log in
            </Link>{" "}
            to import a podcast.
          </p>
        ) : null}
        {pending && (
          <p role="status" className="mt-3 text-sm text-white/60">
            Resolving link… (up to ~10 s, longer if the server is waking up)
          </p>
        )}
        {status && (
          <p role="status" className={`mt-3 text-sm ${status.kind === "ok" ? "text-emerald-400" : "text-red-400"}`}>
            {status.text}
          </p>
        )}
        <div className="mt-6 text-sm text-white/50">
          <p>Examples:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {EXAMPLES.map((x) => (
              <li key={x}>
                <code>{x}</code>
                {x.includes("youtube") && (
                  <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-xs text-amber-300">experimental</span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2">
            YouTube support is experimental: YouTube may block downloads from our server. Spotify exclusives without a public RSS feed cannot be imported.
          </p>
        </div>
      </section>
    </div>
  );
}
