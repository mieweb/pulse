import type { TrackingFrame } from '../../../modules/pulse-callout-detector';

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
  duration: number,
  count = 64,
) {
  const bins = Array<number>(count).fill(1);
  for (let i = 0; i < frames.length; i++) {
    const [ms, , , confidence, locked] = frames[i];
    const first = i === 0 ? 0 : Math.min(count - 1, Math.floor((ms * count) / duration));
    const end = Math.ceil(((frames[i + 1]?.[0] ?? duration) * count) / duration);
    for (let j = first; j < Math.min(count, end); j++)
      bins[j] = Math.min(bins[j], locked ? confidence : -1);
  }
  return bins;
}
