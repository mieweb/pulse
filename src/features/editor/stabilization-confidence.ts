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

/** Earlier recipes scanned their whole input, including the reconstructed
 * input of a legacy baked edit. Version 8 began scanning the selected beat. */
export function savedTrackingWindow(
  recipe: {
    algorithm?: { version: number };
    fullSource?: boolean;
    sourceEdit?: ClipWindow;
    trackingWindow?: ClipWindow;
    referenceMs: number;
  },
  durationMs: number,
) {
  const measured =
    recipe.trackingWindow ??
    (recipe.fullSource && (recipe.algorithm?.version ?? 0) >= 8 ? recipe.sourceEdit : undefined);
  return stabilizationWindow(
    measured ?? { startMs: 0, endMs: durationMs },
    durationMs,
    recipe.referenceMs,
  );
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

export const UNMEASURED = -2;

// Keep short losses visible even when several source frames share one timeline column.
export function confidenceBins(
  frames: readonly Readonly<TrackingFrame>[],
  clip: ClipWindow & { speed?: number; holdEndMs?: number },
  count = 64,
  measured: ClipWindow = clip,
) {
  const bins = Array<number>(count).fill(UNMEASURED);
  const { startMs, endMs } = clip;
  const span = endMs - startMs + (clip.holdEndMs ?? 0) * (clip.speed ?? 1);
  const column = (ms: number) => ((ms - startMs) * count) / span;
  for (let i = 0; i < frames.length; i++) {
    const [ms, , , confidence, locked] = frames[i];
    const begin = Math.max(ms, startMs, measured.startMs);
    const stop = Math.min(frames[i + 1]?.[0] ?? endMs, endMs, measured.endMs);
    if (begin >= stop) continue;
    // A terminal hold repeats the final visible picture, even for a shorter re-trim.
    const end = stop === endMs ? count : Math.ceil(column(stop));
    for (let j = Math.floor(column(begin)); j < end; j++)
      bins[j] = Math.min(bins[j] === UNMEASURED ? 1 : bins[j], locked ? confidence : -1);
  }
  return bins;
}
