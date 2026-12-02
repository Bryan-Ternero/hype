"use client";
import { useState } from "react";
import { API_URL, type Segment } from "@/lib/api";

/** Audio player with live captions: the caption being spoken is highlighted. */
export function ClipPlayer({ audioUrl, captions }: { audioUrl: string; captions: Segment[] }) {
  const [time, setTime] = useState(0);
  const activeIndex = captions.findIndex((s) => time >= s.start && time < s.end);
  return (
    <>
      <audio
        src={`${API_URL}${audioUrl}`}
        controls
        preload="none"
        className="mt-3 w-full"
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onEnded={() => setTime(0)}
      />
      <p className="mt-2 text-sm leading-relaxed">
        {captions.map((s, i) => (
          <span key={i} className={i === activeIndex ? "rounded bg-fuchsia-500/30 text-white" : "text-white/50"}>
            {s.text}{" "}
          </span>
        ))}
      </p>
    </>
  );
}
