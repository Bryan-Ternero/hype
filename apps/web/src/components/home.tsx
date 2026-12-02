"use client";
import Link from "next/link";
import { useState } from "react";
import { ClipList } from "./clip-list";
import { useUser } from "./use-user";

type Mode = "latest" | "following";

/** Home: the social clip feed. "Following" is only offered to logged-in users. */
export function Home() {
  const { user } = useUser();
  const [mode, setMode] = useState<Mode>("latest");
  const active = user ? mode : "latest";

  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-3xl font-black tracking-tight">The best moments of every podcast.</h1>
      <p className="mt-1 mb-6 text-white/60">
        AI-picked clips, one tap from the full episode.{" "}
        <Link href="/import" className="text-fuchsia-400 hover:underline">
          Import a podcast
        </Link>
      </p>
      {user && (
        <div role="tablist" className="mb-6 flex gap-2">
          {(["latest", "following"] as const).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={active === m}
              onClick={() => setMode(m)}
              className={`rounded-full px-4 py-1.5 text-sm font-medium ${active === m ? "bg-fuchsia-600" : "bg-white/10 hover:bg-white/20"}`}
            >
              {m === "latest" ? "Latest" : "Following"}
            </button>
          ))}
        </div>
      )}
      <ClipList
        key={`${active}-${user?.id ?? "anon"}`}
        path={`/feed?mode=${active}&limit=10`}
        loggedIn={!!user}
        empty={
          active === "following"
            ? "Nothing here yet. Follow podcasts to fill this feed."
            : "No clips yet. Import a podcast and transcribe an episode."
        }
      />
    </div>
  );
}
