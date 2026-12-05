import type { TranscriptLine } from '@/core/types/transcription';

/** Timeline milliseconds and a target normalized to the composed picture. */
export type OverlayCallout = {
  /** Editor identity for direct manipulation. */
  id?: string;
  type?: 'arrow' | 'circle' | 'rectangle' | 'text';
  text?: string;
  x: number;
  y: number;
  startMs: number;
  endMs: number;
};

/** A held picture changes only at one of these times. Words keep their highlight until the
 * following word starts or the cue ends. Time in captions is centiseconds. */
export function overlayBoundaries(
  callouts: readonly OverlayCallout[],
  lines: readonly TranscriptLine[],
) {
  const times = new Set<number>([0]);
  for (const item of callouts) {
    times.add(item.startMs);
    times.add(item.endMs);
  }
  for (const line of lines) {
    times.add(line.t0 * 10);
    times.add(line.t1 * 10);
    for (const word of line.words ?? []) {
      if (word.t0 > line.t0 && word.t0 < line.t1) times.add(word.t0 * 10);
    }
  }
  return [...times].filter((t) => Number.isFinite(t) && t >= 0).sort((a, b) => a - b);
}

export function overlayTimeAt(boundaries: readonly number[], ms: number) {
  'worklet';
  let lo = 0;
  let hi = boundaries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (boundaries[mid] <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo ? boundaries[lo - 1] : -1;
}
