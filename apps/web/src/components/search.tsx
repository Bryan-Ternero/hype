"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, formatTimestamp, type Moment, type SearchResponse } from "@/lib/api";
import { ClipCard } from "./clip-card";
import { useUser } from "./use-user";

/** Renders ts_headline output: only the <mark> tags are markup, everything else is plain text (React escapes it). */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/(<mark>[\s\S]*?<\/mark>)/);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("<mark>") && p.endsWith("</mark>") ? (
          <mark key={i} className="rounded bg-fuchsia-500/40 px-0.5 text-white">
            {p.slice(6, -7)}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

function MomentRow({ m }: { m: Moment }) {
  return (
    <li className="rounded-xl border border-white/10 bg-white/5 p-3">
      <p className="text-sm text-white/50">
        {m.podcastTitle} · {m.episodeTitle}
      </p>
      <p className="mt-1 text-sm text-white/80">
        <Snippet text={m.snippet} />
      </p>
      <a
        href={`${m.audioUrl}#t=${Math.floor(m.start)}`}
        target="_blank"
        rel="noreferrer"
        className="mt-1 inline-block text-xs text-fuchsia-400 hover:underline"
      >
        Listen from {formatTimestamp(m.start)}
      </a>
    </li>
  );
}

type Result = { q: string; data: SearchResponse } | { q: string; error: string };

export function Search() {
  const params = useSearchParams();
  const router = useRouter();
  const { user } = useUser();
  const q = params.get("q")?.trim() ?? "";
  const [input, setInput] = useState(q);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    if (q.length < 2) return;
    let cancelled = false;
    api<SearchResponse>(`/search?q=${encodeURIComponent(q)}&limit=20`).then(
      (data) => !cancelled && setResult({ q, data }),
      (err: Error) =>
        !cancelled && setResult({ q, error: err.message === "Invalid input" ? "Enter 2 to 200 characters." : err.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [q]);

  const current = result && result.q === q ? result : null;
  const data = current && "data" in current ? current.data : null;

  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          router.push(`/search?q=${encodeURIComponent(input.trim())}`);
        }}
        className="mb-6 flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Search transcripts and clips — try "exact phrase"'
          aria-label="Search"
          className="flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2"
        />
        <button className="rounded-lg bg-fuchsia-600 px-4 font-medium hover:bg-fuchsia-500">Search</button>
      </form>
      {q.length > 0 && q.length < 2 && <p className="text-white/60">Enter at least 2 characters.</p>}
      {current && "error" in current && <p className="text-red-400">{current.error}</p>}
      {q.length >= 2 && !current && <p className="text-white/60">Searching…</p>}
      {data && data.clips.length === 0 && data.moments.length === 0 && <p className="text-white/60">No results for “{q}”.</p>}
      {data && data.moments.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/50">Moments in transcripts</h2>
          <ul className="space-y-3">
            {data.moments.map((m, i) => (
              <MomentRow key={`${m.episodeId}-${m.start}-${i}`} m={m} />
            ))}
          </ul>
        </section>
      )}
      {data && data.clips.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/50">Clips</h2>
          <div className="space-y-4">
            {data.clips.map((c) => (
              <ClipCard key={c.id} clip={c} loggedIn={!!user} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
