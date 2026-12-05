import type { TranscriptLine } from '@/core/types/transcription';

export type OverlayPosition = { ms: number; x: number; y: number; visible: boolean };

/** The presentation sample held at this moment, including through a variable-frame-rate hold. */
export function sampleAt<T extends { ms: number }>(
  samples: readonly T[],
  ms: number,
): T | undefined {
  'worklet';
  let lo = 0,
    hi = samples.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (samples[mid].ms <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo ? samples[lo - 1] : undefined;
}

/** Timeline milliseconds and a target normalized to the composed picture. */
export type OverlayCallout = {
  /** Editor identity for direct manipulation. */
  id?: string;
  type?: 'arrow' | 'circle' | 'rectangle' | 'text';
  text?: string;
  /** Paint changes only. Confidence can change on a stationary or held frame. */
  motion?: readonly OverlayPosition[];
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
    for (const position of item.motion ?? []) {
      if (position.ms > item.startMs && position.ms < item.endMs) times.add(position.ms);
    }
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

/** Whether AVFoundation's constant-rate composition requests a picture inside [start, end).
 * Compare in the same seconds-to-ms order as the native request, including fractional frames. */
export function containsOutputFrame(startMs: number, endMs: number, fps: number) {
  const index = Math.floor((startMs * fps) / 1000);
  const ms = (index / fps) * 1000;
  return (ms >= startMs ? ms : ((index + 1) / fps) * 1000) < endMs;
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
