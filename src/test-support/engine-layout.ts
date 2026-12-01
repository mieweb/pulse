/** The preview engine whose clip starts a test models. */
export type Engine = 'android' | 'ios';

/**
 * The source frame a window end at `ms` snaps to: the nearest whole frame. iOS
 * (`Join.trimRange`) first rounds the ms to whole ms, Android (`MergePlan.window`) snaps the ms
 * as stored, so a fractional, off-frame end (a legacy window) can land a frame apart.
 */
export function engineFrame(ms: number, fps: number, engine: Engine = 'android'): number {
  return Math.round(((engine === 'ios' ? Math.round(ms) : ms) * fps) / 1000);
}

/**
 * Clip starts as the native preview reports them (pulse-editor `MergePlan.window` on Android,
 * `Join.trimRange` via `Timeline` on iOS): a trimmed window's ends snap to a whole source frame
 * (`engineFrame`), and each slot is whole milliseconds (floored on both; `whole` also models an
 * engine that rounds). The editor takes its `starts` from these reports once the preview has
 * rebuilt.
 */
export function engineLayout(
  edits: readonly { startMs: number; endMs: number; speed: number }[],
  fps: number,
  whole: (ms: number) => number = Math.floor,
  engine: Engine = 'android',
) {
  const frame = (ms: number) => engineFrame(ms, fps, engine);
  const starts: number[] = [];
  let at = 0;
  for (const e of edits) {
    starts.push(at);
    const first = frame(e.startMs);
    const last = Math.max(frame(e.endMs), first + 1);
    at += whole(((last - first) * 1000) / fps / e.speed + 1e-6);
  }
  return { starts, totalMs: at };
}
