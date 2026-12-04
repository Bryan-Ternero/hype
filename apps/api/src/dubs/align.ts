export interface Slot {
  start: number;
  end: number;
}
export interface PlacedSegment {
  /** Where the synthesized segment starts/ends in the dubbed audio (seconds). */
  start: number;
  end: number;
  /** ffmpeg `atempo` factor (1 = unchanged, at most `maxTempo`). */
  tempo: number;
  /** Silence to insert before the segment (seconds). */
  padBefore: number;
}

export const MAX_TEMPO = 1.5;
const MIN_SLOT = 0.2;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Places each synthesized segment at its original start time. A segment longer than its slot is sped up
 * (capped at `maxTempo`); a shorter one leaves silence. If it still overflows, the next segments are
 * pushed later (they never overlap and never start before their original slot).
 * `durations[i]` is the raw synthesized length of segment i; `minDuration` pads the end (never truncates).
 */
export function alignSegments(
  slots: Slot[],
  durations: number[],
  opts: { maxTempo?: number; minDuration?: number } = {},
): { segments: PlacedSegment[]; totalDuration: number } {
  if (slots.length !== durations.length) throw new Error("alignSegments: slots and durations must have the same length");
  const maxTempo = opts.maxTempo ?? MAX_TEMPO;
  let cursor = 0;
  const segments = slots.map((slot, i) => {
    const start = Math.max(slot.start, cursor);
    const slotLen = Math.max(slot.end - slot.start, MIN_SLOT);
    const tempo = durations[i] > slotLen ? Math.min(maxTempo, durations[i] / slotLen) : 1;
    const end = start + durations[i] / tempo;
    const placed = { start: round3(start), end: round3(end), tempo: round3(tempo), padBefore: round3(start - cursor) };
    cursor = end;
    return placed;
  });
  return { segments, totalDuration: round3(Math.max(cursor, opts.minDuration ?? 0)) };
}
