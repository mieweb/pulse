import { TUTOR_FORMAT_IDS } from './tutor-format';
import type { Segment } from '@/db/schema';
import { effMs, isSplitInterior, type ClipWindow } from '@/utils/segment-window';

export const MAX_HOOK_MS = 10_000;
export const SHORT_PULSE_MS = 20_000;
// Converting a trim to source time and back at fractional speed can add a few
// floating-point digits. Allow one nanosecond for arithmetic at either boundary.
export const CLOCK_TOLERANCE_MS = 1e-6;
export const isHookDuration = (ms: number) => ms > 0 && ms <= MAX_HOOK_MS + CLOCK_TOLERANCE_MS;
export const isShortPulse = (ms: number) => ms <= SHORT_PULSE_MS + CLOCK_TOLERANCE_MS;
export { TUTOR_FORMAT_IDS };
export type TutorFormat = (typeof TUTOR_FORMAT_IDS)[number];

export const TUTOR_FORMATS = {
  general: {
    title: 'General Pulse',
    prompt: 'Lead with the result. Show the proof. Leave one takeaway.',
    example: 'Watch this upload pick up where it left off.',
  },
  'pull-request': {
    title: 'Pull request',
    prompt: 'Show what changed. Run the demo. Explain the code last.',
    example: 'Watch what happens when Wi-Fi drops mid-upload.',
  },
  feature: {
    title: 'Feature announcement',
    prompt: 'Show what people can do now. Then show how to start.',
    example: 'Your whole team can edit this draft. Tap Collaborate.',
  },
  'how-to': {
    title: 'How-to',
    prompt: 'Show the goal, teach one step per beat, then show the result.',
    example: 'Here’s how to trim a beat without losing the original.',
  },
  'stand-up': {
    title: 'Stand-up',
    prompt: 'Reuse the hooks. Record only blockers or requests for help.',
    example: 'Uploads now resume. Can someone check this on a slow connection?',
  },
} as const;

export function tutorFormat(value?: string | null): TutorFormat {
  return TUTOR_FORMAT_IDS.find((id) => id === value) ?? 'general';
}

export type BeatWarning = 'review' | 'long' | null;

/** Instructional steps can take longer. This changes reminders only, never the excerpt limit. */
export function beatWarning(ms: number, format: TutorFormat = 'general'): BeatWarning {
  const step = format === 'how-to';
  return ms > (step ? 15_000 : 10_000) + CLOCK_TOLERANCE_MS
    ? 'long'
    : ms >= (step ? 8_000 : 5_000)
      ? 'review'
      : null;
}

/** Export accepts a designated opening of any length, including fractional speeds and holds. */
export function evaluateCut(segments: readonly Segment[]) {
  const playable = segments.filter((s) => effMs(s) > 0);
  const durationMs = playable.reduce((sum, s) => sum + effMs(s), 0);
  const first = playable[0];
  const openingHook = first?.isHook ? first : null;
  return { durationMs, openingHook, needsHook: !isShortPulse(durationMs) && !openingHook };
}

/** Only the excerpt picker supplies a range. A whole beat keeps its existing trim and hold. */
export function hookRangeError(segment: Segment, range?: ClipWindow): string | null {
  const duration = effMs(segment);
  const { startMs, endMs } = range ?? { startMs: 0, endMs: duration };
  if (!(
    startMs >= 0 &&
    endMs > startMs &&
    Number.isFinite(endMs) &&
    endMs <= duration + CLOCK_TOLERANCE_MS
  ))
    return 'The beat changed. Choose the hook again.';
  if (range && !isHookDuration(endMs - startMs)) return 'Choose a hook of 10 seconds or less.';
  const motion = duration - (segment.holdEndMs ?? 0);
  if (startMs >= motion || (endMs < duration - CLOCK_TOLERANCE_MS && endMs >= motion))
    return 'Keep the frozen ending with its last frame, or end the hook earlier.';
  // Both controls use edited playback time, so these split bounds already include speed.
  if (
    (startMs > CLOCK_TOLERANCE_MS && !isSplitInterior(startMs, 0, motion, 1)) ||
    (endMs < duration - CLOCK_TOLERANCE_MS && !isSplitInterior(endMs, startMs, motion, 1))
  )
    return 'This cut leaves a sliver of footage. Adjust Start or Length.';
  return null;
}
