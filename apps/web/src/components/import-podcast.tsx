"use client";
import Link from "next/link";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useUser } from "./use-user";

export function ImportPodcast() {
  const { user } = useUser();
  const [feedUrl, setFeedUrl] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState(false);

  async function onImport(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setStatus(null);
    try {
      const r = await api<{ podcast: { title: string }; episodesImported: number }>("/podcasts", {
        method: "POST",
        body: JSON.stringify({ feedUrl }),
      });
      setStatus({ kind: "ok", text: `Imported "${r.podcast.title}" with ${r.episodesImported} episodes.` });
      setFeedUrl("");
    } catch (err) {
      const text =
        err instanceof ApiError
          ? err.message === "Invalid input"
            ? "Paste a valid http(s) RSS URL."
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
        <h1 className="text-4xl font-black tracking-tight">Import a podcast.</h1>
        <p className="mt-2 text-white/60">Paste an RSS feed. Hype will turn its episodes into short, shareable clips.</p>
        {user ? (
          <form onSubmit={onImport} className="mt-6 flex gap-2">
            <input
              value={feedUrl}
              onChange={(e) => setFeedUrl(e.target.value)}
              type="url"
              required
              placeholder="https://feeds.example.com/podcast.xml"
              aria-label="RSS feed URL"
              className="flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2"
            />
            <button
              disabled={pending}
              className="rounded-lg bg-fuchsia-600 px-4 font-medium hover:bg-fuchsia-500 disabled:opacity-50"
            >
              {pending ? "Importing…" : "Import"}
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
        {status && (
          <p role="status" className={`mt-3 text-sm ${status.kind === "ok" ? "text-emerald-400" : "text-red-400"}`}>
            {status.text}
          </p>
        )}
      </section>

    </div>
  );
}
