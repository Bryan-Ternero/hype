"use client";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, LANGUAGE_LABEL, LANGUAGE_NAME, type Clip, type ClipDub, type DubLanguage } from "@/lib/api";
import { ClipPlayer } from "./clip-player";
import { useUser } from "./use-user";

type View = "original" | DubLanguage;

/**
 * Title, summary and player of a clip with an "Original · Español/English" toggle. A finished dub plays with its
 * translated captions; otherwise logged-in users can queue the dub job, which is polled until it finishes.
 * `loggedIn` is passed by the feed; the public clip page omits it and the session is looked up here.
 */
export function ClipBody({ clip, loggedIn, variant }: { clip: Clip; loggedIn?: boolean; variant: "card" | "page" }) {
  const source = clip.language ?? null;
  // Only the public page needs to look the session up itself.
  return source ? (
    loggedIn === undefined ? <WithSession clip={clip} source={source} variant={variant} /> : <Dubbable clip={clip} source={source} loggedIn={loggedIn} variant={variant} />
  ) : (
    <Content title={clip.title} summary={clip.summary} audioUrl={clip.audioUrl} captions={clip.captions} variant={variant} />
  );
}

function WithSession({ clip, source, variant }: { clip: Clip; source: DubLanguage; variant: "card" | "page" }) {
  const { user } = useUser();
  return <Dubbable clip={clip} source={source} loggedIn={!!user} variant={variant} />;
}

function Content({
  title,
  summary,
  audioUrl,
  captions,
  variant,
  label,
}: {
  title: string;
  summary: string;
  audioUrl: string;
  captions: Clip["captions"];
  variant: "card" | "page";
  label?: string;
}) {
  return (
    <>
      {variant === "page" ? (
        <>
          <h1 className="mt-3 text-2xl font-bold leading-tight">{title}</h1>
          <p className="mt-2 text-white/70">{summary}</p>
        </>
      ) : (
        <>
          <h3 className="mt-2 text-lg font-bold leading-tight">{title}</h3>
          <p className="mt-1 text-sm text-white/70">{summary}</p>
        </>
      )}
      {label && <p className="mt-2 inline-block rounded-full bg-fuchsia-600/20 px-2 py-0.5 text-xs text-fuchsia-300">{label}</p>}
      <ClipPlayer key={audioUrl} audioUrl={audioUrl} captions={captions} />
    </>
  );
}

function Dubbable({ clip, source, loggedIn, variant }: { clip: Clip; source: DubLanguage; loggedIn: boolean; variant: "card" | "page" }) {
  const target: DubLanguage = source === "en" ? "es" : "en";
  const [view, setView] = useState<View>("original");
  const [dub, setDub] = useState<ClipDub | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = dub?.status;

  const refresh = useCallback(async () => {
    const list = await api<ClipDub[]>(`/clips/${clip.id}/dubs`);
    const found = list.find((d) => d.language === target) ?? null;
    setDub(found);
    return found;
  }, [clip.id, target]);

  // Poll while the dub job is in flight; switch to the dub as soon as it is ready.
  useEffect(() => {
    if (status !== "queued" && status !== "running") return;
    const t = setInterval(() => {
      refresh()
        .then((d) => {
          if (d?.status === "done" && d.audioUrl) setView(target);
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(t);
  }, [status, refresh, target]);

  async function choose(next: View) {
    setError(null);
    setView(next);
    if (next === "original" || dub) return;
    setLoading(true);
    try {
      await refresh();
    } catch {
      setError("Could not load the dubbed version.");
    } finally {
      setLoading(false);
    }
  }

  async function startDub() {
    setError(null);
    try {
      const r = await api<{ job: { status: ClipDub["status"]; progress: string | null; error: string | null } }>(`/clips/${clip.id}/dub`, {
        method: "POST",
        body: JSON.stringify({ language: target }),
      });
      setDub({ language: target, title: null, summary: null, captions: null, audioUrl: null, ...r.job });
    } catch (err) {
      setError(err instanceof ApiError ? (err.status === 401 ? "Log in to dub clips." : err.message) : "Could not queue the dub.");
    }
  }

  const ready = view === target && dub?.status === "done" && dub.audioUrl && dub.captions && dub.title && dub.summary;
  const inFlight = status === "queued" || status === "running";
  const tab = (active: boolean) =>
    `rounded-full px-3 py-1 text-xs font-medium ${active ? "bg-fuchsia-600 text-white" : "bg-white/10 text-white/60 hover:text-white"}`;

  return (
    <>
      {ready ? (
        <Content title={dub.title!} summary={dub.summary!} audioUrl={dub.audioUrl!} captions={dub.captions!} variant={variant} label="AI-dubbed voice" />
      ) : (
        <Content title={clip.title} summary={clip.summary} audioUrl={clip.audioUrl} captions={clip.captions} variant={variant} />
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Clip language">
        <button onClick={() => choose("original")} aria-pressed={view === "original"} className={tab(view === "original")}>
          Original
        </button>
        <span className="text-white/30">·</span>
        <button onClick={() => choose(target)} aria-pressed={view === target} className={tab(view === target)}>
          {LANGUAGE_LABEL[target]}
        </button>
      </div>
      {view === target && !ready && (
        <div className="mt-2 text-xs">
          {loading && <p className="text-white/50">Loading…</p>}
          {!loading && inFlight && (
            <p className="animate-pulse text-fuchsia-300">
              {status === "queued" ? "Dub queued…" : "Dubbing…"}
              {dub?.progress ? ` (${dub.progress})` : ""}
            </p>
          )}
          {!loading && !inFlight && loggedIn && (
            <button onClick={startDub} className="rounded-full bg-fuchsia-600/20 px-3 py-1 font-medium text-fuchsia-300 hover:opacity-80">
              {status === "failed" ? `Retry dub to ${LANGUAGE_NAME[target]}` : `Dub to ${LANGUAGE_NAME[target]}`}
            </button>
          )}
          {!loading && !inFlight && !loggedIn && <p className="text-white/50">Log in to dub this clip to {LANGUAGE_NAME[target]}.</p>}
          {status === "failed" && dub?.error && <p className="mt-1 text-red-400">{dub.error}</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {error}
        </p>
      )}
    </>
  );
}
