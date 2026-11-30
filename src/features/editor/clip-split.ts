import { anchorForExactPlayhead } from '@/core/clip-anchor';
import {
  isSplitInterior,
  snapToFrame,
  sourceAtTime,
  SPLIT_BOUNDARY_TOLERANCE_MS,
  timeAtSource,
} from '@/utils/segment-window';

import { clamp, clipIndexAt } from './timeline-geometry';

/**
 * Whether a selected clip contains two nonempty halves at this timeline position. `frameMs` is
 * one of the clip's source frames: the preview cuts on whole frames, so a half shorter than that
 * is the existing boundary (see `isSplitInterior`).
 */
export function canSplitClip(
  edit: { startMs: number; endMs: number; speed: number },
  slotStartMs: number,
  totalMs: number,
  timeMs: number,
  frameMs = 0,
): boolean {
  'worklet';
  // The preview represents an end seek as totalMs - 1, as exact insertion anchors do.
  if (!Number.isFinite(timeMs) || timeMs >= totalMs - SPLIT_BOUNDARY_TOLERANCE_MS) return false;
  // As the preview plays it (see `sourceAtTime`), on its whole-frame window.
  return isSplitInterior(
    sourceAtTime(edit, slotStartMs, timeMs, frameMs),
    snapToFrame(edit.startMs, frameMs),
    snapToFrame(edit.endMs, frameMs),
    edit.speed,
    frameMs,
  );
}

/** Main-toolbar availability follows the playhead even when no clip is selected. `frameMs`
 * holds each clip's source frame length, in clip order. */
export function canSplitAtPlayhead(
  edits: readonly { startMs: number; endMs: number; speed: number }[],
  starts: readonly number[],
  totalMs: number,
  timeMs: number,
  frameMs: readonly number[] = [],
): boolean {
  'worklet';
  const i = clipIndexAt(starts, timeMs);
  return !!edits[i] && canSplitClip(edits[i], starts[i], totalMs, timeMs, frameMs[i] ?? 0);
}

/** Re-read the playhead when pressed: the toolbar's enabled state can lag playback. */
export function clipSplitAnchor(
  clips: Parameters<typeof anchorForExactPlayhead>[0],
  layout: { starts: readonly number[]; totalMs: number },
  timeMs: number,
  freshId: () => string,
  frameMs: readonly number[] = [],
) {
  const anchor = anchorForExactPlayhead(
    clips,
    layout.starts,
    layout.totalMs,
    timeMs,
    freshId,
    frameMs,
  );
  return 'before' in anchor && anchor.split ? anchor : null;
}

/**
 * Where the playhead goes to stay on a moment of a clip's source after the clips changed (a speed
 * change, Reset, Undo/Redo), or null while that clip isn't in the list. `frameMs` as above.
 *
 * The moment stays in the clip it was in, except where a split moved it to a neighbour: a Redo
 * of a split keeps the rejoined clip's id on the left half, while the cut itself (the left half's
 * end) is the right half's first frame. There the playhead goes onto the boundary, as after the
 * Split, not a frame into the left half. A clip's end otherwise stops at its last source frame.
 */
export function playheadAtSource(
  clips: readonly {
    id: string;
    uri: string;
    edit: { startMs: number; endMs: number; speed: number };
  }[],
  layout: { starts: readonly number[]; totalMs: number },
  keep: { id: string; sourceMs: number },
  frameMs: readonly number[],
): number | null {
  const kept = clips.findIndex((c) => c.id === keep.id);
  if (kept < 0) return null;
  // The preview's whole-frame window, within a microsecond (floating-point error through speed).
  const window = (j: number) => ({
    startMs: snapToFrame(clips[j].edit.startMs, frameMs[j] ?? 0),
    endMs: snapToFrame(clips[j].edit.endMs, frameMs[j] ?? 0),
  });
  const holds = (j: number) =>
    !!clips[j] &&
    clips[j].uri === clips[kept].uri &&
    window(j).startMs - 0.001 <= keep.sourceMs &&
    keep.sourceMs < window(j).endMs - 0.001;
  const i = [kept, kept + 1, kept - 1].find(holds) ?? kept;
  const c = clips[i];
  const { startMs, endMs } = window(i);
  const start = layout.starts[i] ?? 0;
  const end = i + 1 < layout.starts.length ? layout.starts[i + 1] : layout.totalMs;
  const at = timeAtSource(c.edit, start, clamp(keep.sourceMs, startMs, endMs), frameMs[i] ?? 0);
  return clamp(at, start, Math.max(start, end - (frameMs[i] ?? 0) / c.edit.speed));
}
