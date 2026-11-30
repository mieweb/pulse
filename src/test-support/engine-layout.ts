/**
 * Clip starts as the native preview reports them (pulse-editor `MergePlan.window` on Android,
 * `Timeline.trimRange` on iOS): a trimmed window's ends snap to the nearest whole source frame,
 * and each slot is whole milliseconds (floored on Android, rounded on iOS). The editor takes its
 * `starts` from these reports once the preview has rebuilt.
 */
export function engineLayout(
  edits: readonly { startMs: number; endMs: number; speed: number }[],
  fps: number,
  whole: (ms: number) => number = Math.floor,
) {
  const frame = (ms: number) => Math.round((ms * fps) / 1000);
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
