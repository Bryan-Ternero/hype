"use client";
import { useState } from "react";

/** Shares the public clip page: native share sheet when available, otherwise copies the link. */
export function ShareButton({ clipId, title }: { clipId: string; title: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");

  async function share() {
    const url = `${window.location.origin}/c/${clipId}`;
    setStatus("idle");
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return; // user closed the sheet
        // any other failure: fall back to copying
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setStatus("copied");
      setTimeout(() => setStatus("idle"), 2000);
    } catch {
      setStatus("error");
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button onClick={share} className="text-white/60 hover:text-white">
        Share
      </button>
      <span role="status" aria-live="polite" className={status === "error" ? "text-xs text-red-400" : "text-xs text-fuchsia-400"}>
        {status === "copied" ? "Link copied" : status === "error" ? "Could not copy the link" : ""}
      </span>
    </span>
  );
}
