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
    const time = (ms: number) =>
      timeAtSource(clips[i].edit, origin, ms, callout.frameMs ?? frameMs[i]);
    const startMs = Math.max(origin, time(callout.startMs));
    const endMs = Math.min(end, time(callout.endMs));
    return endMs > startMs ? [{ ...callout, startMs, endMs }] : [];
  });
}

export function calloutAnchor(
  ms: number,
  clips: readonly EditorClip[],
  layout: TimelineLayout,
  frameMs: readonly number[],
) {
  const i = clipIndexAt(layout.starts, ms);
  const clip = clips[i];
  if (!clip || ms < 0 || ms >= layout.totalMs) return null;
  const origin = layout.starts[i];
  const startMs = Math.max(0, sourceAtTime(clip.edit, origin, ms, frameMs[i]));
  const endMs = Math.min(
    clip.sourceMs,
    sourceAtTime(clip.edit, origin, layout.starts[i + 1] ?? layout.totalMs, frameMs[i]),
  );
  if (endMs <= startMs) return null;
  return { clip, startMs, endMs, frameMs: frameMs[i] };
}
