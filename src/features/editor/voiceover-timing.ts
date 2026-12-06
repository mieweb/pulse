import { narratedStillLineage, voiceoverParts } from '@/core/media/voiceover-placement';
import { takeDuration } from '@/core/media/voiceover-timing';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { canNarrateStill } from '@/utils/segment-window';

import { clipIndexAt } from './timeline-geometry';

export type BeatLayout = { starts: readonly number[]; totalMs: number };

// Native seeks can land on the preceding frame at a cut. Show a frame inside the still while
// the microphone records from its logical start, even for a very short retake.
export const stillPreviewTime = (startMs: number, durationMs: number) =>
  startMs + Math.min(100, durationMs / 2);

/** A tapped take owns its recording mode, even when another beat is now under the playhead. */
export function stillForVoiceover(
  segments: readonly Segment[],
  layout: BeatLayout,
  position: number,
  /** Undefined for the + menu. A timeline recording without a still anchor keeps ordinary corrections. */
  takeAnchor?: string | null,
) {
  const lineage = takeAnchor && narratedStillLineage(takeAnchor);
  const target =
    takeAnchor === undefined
      ? segments[clipIndexAt(layout.starts, position)]
      : lineage
        ? segments.find((s) => (s.voiceoverLineage ?? s.id) === lineage)
        : undefined;
  return target && canNarrateStill(target) ? target.id : undefined;
}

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
  let newest;
  for (let i = takes.length - 1; i >= 0; i--) {
    const take = takes[i];
    for (const part of voiceoverParts(take)) {
      // The original Record press can precede the first retained microphone sample.
      const originalPress =
        part.trimStartMs === take.trimStartMs &&
        part.startMs === take.startMs &&
        take.recordStartMs === position;
      if (
        (part.startMs <= position || originalPress) &&
        position < part.startMs + takeDuration(part)
      ) {
        const sourceMs =
          part.trimStartMs + Math.max(0, position - part.startMs) * part.playbackRate;
        const hit = { take, sourceMs };
        if (take.id === preferred || !preferred) return hit;
        newest ??= hit;
        break;
      }
    }
  }
  return newest;
}

/** Select the audible bar under the playhead. At a shared join the starting bar wins;
 * a lone trailing edge still selects its take for Undo. */
export function takeAtPlayhead(takes: readonly VoiceoverTake[], at: number) {
  let ending: VoiceoverTake | undefined;
  for (let i = takes.length - 1; i >= 0; i--) {
    const take = takes[i];
    for (const part of voiceoverParts(take)) {
      const end = part.startMs + takeDuration(part);
      if (part.startMs <= at && at < end) return take;
      if (!ending && end === at) ending = take;
    }
  }
  return ending;
}
