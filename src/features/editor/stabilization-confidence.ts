import type { TrackingFrame } from '../../../modules/pulse-callout-detector';
import type { ClipWindow } from '@/utils/segment-window';

// Both native trackers include the picture held at startMs, even if its PTS
// precedes the trim. Keep all timestamps on the full recording's clock.
export function stabilizationWindow(clip: ClipWindow, durationMs: number, referenceMs: number) {
  const startMs = Math.max(0, clip.startMs);
  const endMs = Math.min(durationMs, clip.endMs);
  if (!(startMs < endMs)) throw new Error('This beat is outside the video.');
  return { startMs, endMs, referenceMs: Math.max(startMs, Math.min(endMs - 1, referenceMs)) };
}

export function frameIndexAt(frames: readonly Readonly<TrackingFrame>[], ms: number) {
  let left = 0,
    right = frames.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (frames[mid][0] <= ms) left = mid + 1;
    else right = mid;
  }
  return Math.max(0, left - 1);
}

// Keep short losses visible even when several source frames share one timeline column.
export function confidenceBins(
  frames: readonly Readonly<TrackingFrame>[],
  { startMs, endMs }: ClipWindow,
  count = 64,
) {
  const bins = Array<number>(count).fill(1);
  const column = (ms: number) => ((ms - startMs) * count) / (endMs - startMs);
  for (let i = 0; i < frames.length; i++) {
    const [ms, , , confidence, locked] = frames[i];
    // Older stamps can cover the whole recording, including pictures trimmed away since.
    const first = i === 0 ? 0 : Math.max(0, Math.floor(column(ms)));
    const end = Math.ceil(column(frames[i + 1]?.[0] ?? endMs));
    for (let j = first; j < Math.min(count, end); j++)
      bins[j] = Math.min(bins[j], locked ? confidence : -1);
  }
  return bins;
}
