"use client";
import { useCallback, useEffect, useState } from "react";
import { api, type FeedClip, type FeedPage } from "@/lib/api";
import { ClipCard } from "./clip-card";

/** Cursor-paginated list of clip cards with a "Load more" button. Remount (change `key`) to reset it. */
export function ClipList({ path, loggedIn, empty }: { path: string; loggedIn: boolean; empty: string }) {
  const [clips, setClips] = useState<FeedClip[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchPage = useCallback(
    (after: string | null) => {
      const sep = path.includes("?") ? "&" : "?";
      return api<FeedPage>(`${path}${after ? `${sep}cursor=${encodeURIComponent(after)}` : ""}`);
    },
    [path],
  );

  // First page. The effect only sets state from the promise callback, never synchronously.
  useEffect(() => {
    let cancelled = false;
    fetchPage(null).then(
      (page) => {
        if (cancelled) return;
        setClips(page.clips);
        setCursor(page.nextCursor);
        setLoaded(true);
      },
      (err: Error) => !cancelled && setError(err.message),
    );
    return () => {
      cancelled = true;
    };
  }, [fetchPage]);

  async function loadMore() {
    if (!cursor || loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage(cursor);
      setClips((prev) => [...prev, ...page.clips]);
      setCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load clips.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      {error && <p className="mb-3 text-red-400">{error}</p>}
      {loaded && clips.length === 0 && <p className="text-white/60">{empty}</p>}
      <div className="space-y-4">
        {clips.map((c) => (
          <ClipCard key={c.id} clip={c} loggedIn={loggedIn} />
        ))}
      </div>
      {!loaded && !error && <p className="text-white/60">Loading…</p>}
      {cursor && (
        <button
          onClick={() => void loadMore()}
          disabled={loading}
          className="mt-6 rounded-lg border border-white/15 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-50"
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
