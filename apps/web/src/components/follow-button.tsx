"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";

/** Optimistic follow toggle; rolls back if the request fails. */
export function FollowButton({
  podcastId,
  initialFollowing,
  initialCount,
  loggedIn,
}: {
  podcastId: string;
  initialFollowing: boolean;
  initialCount: number;
  loggedIn: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState({ following: initialFollowing, count: initialCount });
  const [error, setError] = useState(false);

  async function toggle() {
    if (!loggedIn) return router.push("/login");
    const before = state;
    const next = !before.following;
    setError(false);
    setState({ following: next, count: before.count + (next ? 1 : -1) });
    try {
      const r = await api<{ following: boolean; followerCount: number }>(`/podcasts/${podcastId}/follow`, {
        method: next ? "PUT" : "DELETE",
      });
      setState({ following: r.following, count: r.followerCount });
    } catch {
      setState(before);
      setError(true);
    }
  }

  return (
    <div className="mt-3 flex items-center gap-3">
      <button
        onClick={toggle}
        aria-pressed={state.following}
        className={`rounded-full px-4 py-1.5 text-sm font-medium ${state.following ? "border border-white/20 hover:bg-white/10" : "bg-fuchsia-600 hover:bg-fuchsia-500"}`}
      >
        {state.following ? "Following" : "Follow"}
      </button>
      <span className="text-sm text-white/50">
        {state.count} {state.count === 1 ? "follower" : "followers"}
      </span>
      {error && (
        <span role="alert" className="text-xs text-red-400">
          Could not update follow.
        </span>
      )}
    </div>
  );
}
