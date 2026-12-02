import { ImageResponse } from "next/og";
import { fetchPublicClip } from "@/lib/server-api";

export const alt = "Hype podcast clip";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Deterministic pseudo-random bar heights (20–100 %) so each clip gets its own waveform. */
function waveform(seed: string, bars: number): number[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return Array.from({ length: bars }, (_, i) => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const envelope = 0.55 + 0.45 * Math.sin((i / bars) * Math.PI);
    return Math.round((20 + (h % 81)) * envelope);
  });
}

const clamp = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await fetchPublicClip(id);
  const title = data ? clamp(data.clip.title, 110) : "Clip not found";
  const podcast = data ? clamp(data.podcast.title, 60) : "Hype";
  const bars = waveform(id, 48);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          color: "white",
          background: "linear-gradient(135deg, #0a0a0a 0%, #3b0764 100%)",
        }}
      >
        <div style={{ display: "flex", fontSize: 34, color: "#e879f9", fontWeight: 700 }}>Hype</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 30, color: "rgba(255,255,255,0.65)" }}>{podcast}</div>
          <div style={{ display: "flex", fontSize: title.length > 70 ? 54 : 70, fontWeight: 800, lineHeight: 1.1, marginTop: 16 }}>{title}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", height: 110, gap: 8 }}>
          {bars.map((pct, i) => (
            <div key={i} style={{ display: "flex", width: 14, height: `${pct}%`, borderRadius: 7, background: i < 18 ? "#e879f9" : "rgba(255,255,255,0.3)" }} />
          ))}
        </div>
      </div>
    ),
    size,
  );
}
