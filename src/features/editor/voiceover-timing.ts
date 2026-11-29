import { takeDuration } from '@/core/media/voiceover-timing';
import type { VoiceoverTake } from '@/db/schema';

import { clipIndexAt } from './timeline-geometry';

export type BeatLayout = { starts: readonly number[]; totalMs: number };

export function recordingBeat(layout: BeatLayout, position: number) {
  if (!Number.isFinite(position) || position < 0 || position >= layout.totalMs) return null;
  const index = clipIndexAt(layout.starts, position);
  return index < 0 ? null : { index, endMs: layout.starts[index + 1] ?? layout.totalMs };
}

/** In an overlap the last painted (newest) take wins unless a transcript word picked its take. */
export function correctionTarget(
  takes: readonly VoiceoverTake[],
  position: number,
  preferred?: string,
) {
  const contains = (t: VoiceoverTake) =>
    (t.startMs <= position || t.recordStartMs === position) &&
    position < t.startMs + takeDuration(t);
  const picked = takes.find((t) => t.id === preferred && contains(t));
  if (picked) return picked;
  for (let i = takes.length - 1; i >= 0; i--) if (contains(takes[i])) return takes[i];
  return undefined;
}

/** Scrubbing to a shared join selects the take starting there. A lone trailing edge still
 * selects its take for Undo; recording keeps correctionTarget’s half-open semantics. */
export function takeAtPlayhead(takes: readonly VoiceoverTake[], at: number) {
  const active = correctionTarget(takes, at);
  if (active) return active;
  for (let i = takes.length - 1; i >= 0; i--) {
    const take = takes[i];
    if (take.startMs + takeDuration(take) === at) return take;
  }
  return undefined;
}
