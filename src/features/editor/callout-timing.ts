import type { Callout } from '@/core/media/callout';
import { sourceAtTime, timeAtSource } from '@/utils/segment-window';
import { clipIndexAt, type TimelineLayout } from './timeline-geometry';
import type { EditorClip } from './use-editor-draft';

/** The time window visible on the current draft after trims, speed changes and reordering. */
export type TimelineCallout = Pick<
  Callout,
  'id' | 'type' | 'text' | 'x' | 'y' | 'startMs' | 'endMs'
>;

export function layoutCallouts(
  saved: readonly Callout[],
  clips: readonly { id: string; edit: { startMs: number; speed: number } }[],
  layout: { starts: readonly number[]; totalMs: number },
  frameMs: readonly number[] = [],
): TimelineCallout[] {
  return saved.flatMap((callout) => {
    const i = clips.findIndex((clip) => clip.id === callout.clipId);
    if (i < 0) return [];
    const origin = layout.starts[i];
    const end = layout.starts[i + 1] ?? layout.totalMs;
    const frame = callout.frameMs ?? frameMs[i];
    // A nonzero window starts on the native source frame. Wait for an old callout's
    // source rate instead of briefly showing it against the unsnapped trim.
    if (clips[i].edit.startMs > 0 && !(frame > 0)) return [];
    const time = (ms: number) => timeAtSource(clips[i].edit, origin, ms, frame);
    const startMs = Math.max(origin, time(callout.startMs));
    const endMs = Math.min(end, time(callout.endMs));
    return endMs > startMs ? [{ ...callout, startMs, endMs }] : [];
  });
}

export function calloutAnchor(ms: number, clips: readonly EditorClip[], layout: TimelineLayout) {
  const i = clipIndexAt(layout.starts, ms);
  const clip = clips[i];
  if (!clip || ms < 0 || ms >= layout.totalMs) return null;
  const origin = layout.starts[i];
  return { clip, offsetMs: ms - origin, beatMs: (layout.starts[i + 1] ?? layout.totalMs) - origin };
}

export type CalloutAnchor = NonNullable<ReturnType<typeof calloutAnchor>>;

/** Capture the timeline position immediately; convert it only once the source grid is known. */
export function calloutSourceWindow({ clip, offsetMs, beatMs }: CalloutAnchor, frameMs: number) {
  if (!(frameMs > 0) || !Number.isFinite(frameMs)) return null;
  const startMs = Math.max(0, sourceAtTime(clip.edit, 0, offsetMs, frameMs));
  const endMs = Math.min(clip.sourceMs, sourceAtTime(clip.edit, 0, beatMs, frameMs));
  return endMs > startMs ? { clip, startMs, endMs, frameMs } : null;
}
