export const MAX_VOICEOVER_RATE = 1.25;
export const MAX_VOICEOVER_OVERRUN_MS = 2000;

/** Fit this recording only. Subsequent video edits preserve its saved rate and draft position. */
export function fitNarration(durationMs: number, availableMs: number) {
  if (
    !Number.isFinite(availableMs) ||
    !Number.isFinite(durationMs) ||
    availableMs <= 0 ||
    durationMs <= 0
  )
    return { rate: 1, message: 'No time available in this beat.' };
  const over = durationMs - availableMs;
  if (over <= 0) return { rate: 1, message: 'Take fits at original speed.' };
  const rate = durationMs / availableMs;
  if (over > MAX_VOICEOVER_OVERRUN_MS || rate > MAX_VOICEOVER_RATE)
    return {
      rate: 1,
      message: 'Kept original speed. Fit allows up to 2 seconds over and 1.25× speed.',
    };
  return { rate, message: `Fit to beat at ${rate.toFixed(2)}×.` };
}

type TakeWindow = {
  trimStartMs: number;
  trimEndMs: number;
  playbackRate?: number;
};

export function takeDuration(take: TakeWindow) {
  'worklet';
  return (take.trimEndMs - take.trimStartMs) / (take.playbackRate ?? 1);
}
