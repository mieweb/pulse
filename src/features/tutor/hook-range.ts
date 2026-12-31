import { isHookDuration, MAX_HOOK_MS } from '@/core/tutor';
import type { ClipWindow } from '@/utils/segment-window';

export function initialHookRange(duration: number, holdEndMs = 0): ClipWindow {
  return {
    startMs: 0,
    endMs: isHookDuration(duration)
      ? duration
      : Math.min(5000, Math.max(0, duration - holdEndMs - 100)),
  };
}

/** Move the whole window or change its length. Keep fractional clip ends exact. */
export function adjustHookRange(
  range: ClipWindow,
  duration: number,
  field: 'start' | 'length',
  step: number,
): ClipWindow {
  const { startMs, endMs } = range;
  const length = endMs - startMs;
  if (field === 'start') {
    const start = Math.max(0, Math.min(duration - length, startMs + step));
    return { startMs: start, endMs: Math.min(duration, start + length) };
  }
  const min = Math.min(500, duration - startMs);
  return {
    startMs,
    endMs: Math.min(duration, startMs + MAX_HOOK_MS, Math.max(startMs + min, endMs + step)),
  };
}
