import { snapToFrame, sourceAtTime, timeAtSource } from '@/utils/segment-window';
import { clipIndexAt, type TimelineLayout } from './timeline-geometry';
import type { EditorClip } from './use-editor-draft';

/** These IDs and URIs are local. The standalone shell translates both at the room boundary. */
export type EditorFocus = {
  activity: 'viewing' | 'playing' | 'scrubbing' | 'trimming' | 'captions' | 'editing';
  clipId?: string;
  sourceUri?: string;
  sourceMs?: number;
};
export type EditorPeer = {
  id: string;
  name: string;
  color: string;
  initial: string;
  focus: EditorFocus;
};
export type EditorPresence = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly EditorPeer[];
  setLocal: (focus: EditorFocus | null) => void;
  registerTimeline: (timeline: {
    sourceUri: (clipId: string) => string | undefined;
    resolve: (focus: EditorFocus) => number | null;
    jump: (focus: EditorFocus) => void;
  }) => () => void;
};

export type PresenceTimeline = {
  clips: readonly Pick<EditorClip, 'id' | 'uri' | 'edit'>[];
  layout: TimelineLayout;
  frameMs: readonly number[];
};

/** A trim grip previews the untrimmed split half. Its target may lie past the next beat. */
export function focusAtPlayhead(
  { clips, layout, frameMs }: PresenceTimeline,
  activity: EditorFocus['activity'],
  timeMs: number,
  trimmingId: string | null,
): EditorFocus {
  if (!Number.isFinite(timeMs) || layout.totalMs <= 0) return { activity };
  const i = trimmingId
    ? clips.findIndex((clip) => clip.id === trimmingId)
    : clipIndexAt(layout.starts, timeMs);
  const clip = clips[i];
  if (!clip) return { activity };
  const { edit } = clip;
  const focus = { activity, clipId: clip.id, sourceUri: clip.uri };
  const preview = trimmingId ? { startMs: edit.baseWindow?.startMs ?? 0, speed: edit.speed } : edit;
  // An exact end seek displays the last millisecond of the last beat.
  const at =
    !trimmingId && timeMs === layout.totalMs ? Math.max(layout.starts[i], timeMs - 1) : timeMs;
  const sourceMs = sourceAtTime(preview, layout.starts[i], at, frameMs[i]);
  // During a narrated hold there is no further source time to share.
  if (
    !Number.isFinite(sourceMs) ||
    sourceMs < 0 ||
    (!trimmingId && sourceMs >= snapToFrame(edit.endMs, frameMs[i]))
  )
    return focus;
  return { ...focus, sourceMs };
}

/** Never move a peer onto a duplicate clip or clamp a stale location to a new trim. */
export function resolveEditorFocus(
  { clips, layout, frameMs }: PresenceTimeline,
  { clipId, sourceUri, sourceMs }: EditorFocus,
): number | null {
  if (!clipId || !sourceUri || sourceMs == null || !Number.isFinite(sourceMs)) return null;
  const i = clips.findIndex((clip) => clip.id === clipId);
  if (i < 0 || clips[i].uri !== sourceUri) return null;
  const { edit } = clips[i];
  if (
    sourceMs < snapToFrame(edit.startMs, frameMs[i]) ||
    sourceMs >= snapToFrame(edit.endMs, frameMs[i])
  )
    return null;
  const ms = timeAtSource(edit, layout.starts[i], sourceMs, frameMs[i]);
  return ms >= layout.starts[i] && ms < (layout.starts[i + 1] ?? layout.totalMs) ? ms : null;
}
