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

/** Select the audible bar under the playhead. At a shared join the starting bar wins;
 * a lone trailing edge still selects its take for Undo. */
export function takeAtPlayhead(takes: readonly VoiceoverTake[], at: number) {
  let ending: VoiceoverTake | undefined;
  for (let i = takes.length - 1; i >= 0; i--) {
    const take = takes[i];
    const end = take.startMs + takeDuration(take);
    if (take.startMs <= at && at < end) return take;
    if (!ending && end === at) ending = take;
  }
  return ending;
}
