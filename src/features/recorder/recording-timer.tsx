import { useEffect, useState } from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';

import { beatWarning, type BeatWarning, type TutorFormat } from '@/core/tutor';
import type { Segment } from '@/db/schema';
import { formatDuration } from '@/utils/format';
import { effMs } from '@/utils/segment-window';

/**
 * The recorder's running total: the saved clips, plus the take in progress while recording.
 * Its own component so the 100 ms tick re-renders this text alone, not the recorder screen
 * (on a slower Android phone, a whole-screen render per tick kept the JS thread busy enough to
 * delay the record button's taps).
 */
export function RecordingTimer({
  segments,
  coaching,
  onWarning,
  startedAt,
  stoppedAt,
  style,
}: {
  segments: Segment[];
  coaching?: TutorFormat;
  onWarning: (warning: BeatWarning) => void;
  /** Wall-clock start of the take in progress; null when idle. */
  startedAt: number | null;
  /** When its stop was asked for: the total holds there while the clip saves. */
  stoppedAt: number | null;
  style: StyleProp<TextStyle>;
}) {
  const elapsed = useTakeDuration(startedAt, stoppedAt);
  const totalMs = segments.reduce((sum, s) => sum + effMs(s), 0) + elapsed;
  const warning = coaching && stoppedAt == null ? beatWarning(elapsed, coaching) : null;
  // Only cross the screen boundary when the warning changes. Its button sits near
  // the shutter so the clock can stay in view without becoming a high tap target.
  useEffect(() => {
    onWarning(warning);
    return () => onWarning(null);
  }, [onWarning, warning]);
  // Floored like a playhead while recording, so it doesn't tick to the next second half a second
  // early; at rest it rounds, like the draft's total on Home.
  const total = formatDuration(totalMs, { pad: true, floor: startedAt != null });
  return (
    <Text
      style={style}
      maxFontSizeMultiplier={1.3}
      // Stopped (saving) reads as recorded: the total is frozen at `stoppedAt` by then.
      accessibilityLabel={`${startedAt != null && stoppedAt == null ? 'Recording' : 'Recorded'}, ${total}`}>
      {total}
    </Text>
  );
}

// While idle this is just the sum of saved clip durations; while recording it adds the
// wall-clock elapsed since `startedAt`, ticking every 100ms, and holds at `stoppedAt` once the
// take is stopped. When the clip is saved its precise file duration lands in `segments` and the
// live estimate is dropped — a sub-second snap that's expected.
function useTakeDuration(startedAt: number | null, stoppedAt: number | null): number {
  // Only the interval mutates `now`; elapsed is derived in render. A stale `now` (idle, or the
  // first 100ms of a fresh recording) yields a negative diff that the clamp floors to 0.
  const [now, setNow] = useState(0);
  const ticking = startedAt != null && stoppedAt == null;

  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [ticking]);

  if (startedAt == null) return 0;
  return Math.max(0, (stoppedAt ?? now) - startedAt);
}
