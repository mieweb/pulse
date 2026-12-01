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
 * One source frame of a clip at `fps`, ms, or NaN until its rate is known. The editor doesn't guess
 * a grid: a guessed 30 fps would cut a 10 fps clip a third of a frame in (Android pads that half to
 * a whole frame, playing one twice). NaN refuses a cut (`isSplitInterior`), so Split is off and an
 * exact + goes to the nearer clip edge until the probe answers, as trimming waits for it.
 */
export function sourceFrameMs(fps: number | null): number {
  return fps != null && fps > 0 ? 1000 / fps : NaN;
}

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
 * change, Reset, Undo/Redo), or null while no clip holds it. `frameMs` as above.
 *
 * The moment stays in the clip it was in, except where a split moved it to a neighbour: a Redo
 * of a split keeps the rejoined clip's id on the left half, while the cut itself (the left half's
 * end) is the right half's first frame. There the playhead goes onto the boundary, as after the
 * Split, not a frame into the left half. A clip's end otherwise stops at its last source frame.
 * Only a neighbour whose window continues the clip's is a split's other half: a duplicate of the
 * same file that overlaps it isn't.
 *
 * A clip that went (an Undo of a split takes out its right half) hands the moment to the clip of
 * the same file whose window holds it (the rejoined original), the one nearest `keep.index`.
 */
export function playheadAtSource(
  clips: readonly {
    id: string;
    uri: string;
    edit: { startMs: number; endMs: number; speed: number };
  }[],
  layout: { starts: readonly number[]; totalMs: number },
  keep: { id: string; sourceMs: number; uri?: string; index?: number },
  frameMs: readonly number[],
  canvasFrameMs = 0,
): number | null {
  // The preview's whole-frame window, within a microsecond (floating-point error through speed).
  const window = (j: number) => ({
    startMs: snapToFrame(clips[j].edit.startMs, frameMs[j] ?? 0),
    endMs: snapToFrame(clips[j].edit.endMs, frameMs[j] ?? 0),
  });
  const holdsIn = (uri: string | undefined) => (j: number) =>
    !!clips[j] &&
    clips[j].uri === uri &&
    window(j).startMs - 0.001 <= keep.sourceMs &&
    keep.sourceMs < window(j).endMs - 0.001;
  let kept = clips.findIndex((c) => c.id === keep.id);
  if (kept < 0) {
    const near = keep.index ?? 0;
    kept = clips
      .map((_, j) => j)
      .filter(holdsIn(keep.uri))
      .reduce((best, j) => (best < 0 || Math.abs(j - near) < Math.abs(best - near) ? j : best), -1);
    if (kept < 0) return null;
  }
  // A neighbour takes the moment only as the other half of a split: same file, its window
  // continuing this one's. Two imports of one file can sit side by side with overlapping windows;
  // a moment trimmed off one of those stays in it, on its nearer end.
  const holds = holdsIn(clips[kept].uri);
  const continues = (a: number, b: number) =>
    !!clips[a] &&
    !!clips[b] &&
    Math.abs(window(a).endMs - window(b).startMs) <= SPLIT_BOUNDARY_TOLERANCE_MS;
  const i =
    [kept, kept + 1, kept - 1].find(
      (j) => holds(j) && (j === kept || (j > kept ? continues(kept, j) : continues(j, kept))),
    ) ?? kept;
  const c = clips[i];
  const { startMs, endMs } = window(i);
  const start = layout.starts[i] ?? 0;
  const end = i + 1 < layout.starts.length ? layout.starts[i + 1] : layout.totalMs;
  const frame = frameMs[i] > 0 ? frameMs[i] : 0;
  const at = timeAtSource(c.edit, start, clamp(keep.sourceMs, startMs, endMs), frame);
  if (at < end || !(frame > 0)) return clamp(at, start, Math.max(start, end));
  // Past the slot, the moment is on the clip's last output frame.
  return clamp(lastFrameAt(c.edit, start, frame, canvasFrameMs), start, Math.max(start, end));
}

/**
 * Where a clip's last output frame starts on the timeline, its slot starting at `slotStartMs`,
 * `frameMs` its source frame (> 0) and `canvasFrameMs` the canvas's (the preview's and export's
 * frame rate, `MergeOptions.fps`; 0 when unknown), so the preview shows there the frame that
 * playing to the clip's end and the export end on.
 *
 * - Usually the last source frame: counted in whole frames from the first frame of the preview's
 *   window (`snapToFrame`), not through the µs-rounded window ends, which can land a hair before
 *   it. Not the slot's end less a frame: the stored end can be off the grid (a trim grip stores
 *   whole ms, 19733 for the frame at 19733.333), and the slot is whole ms (floored), so that can
 *   fall before the last frame, and the preview would show the one before.
 * - A clip sped past the canvas rate (a 30 fps clip at 1.1× or 1.25× on a 30 fps canvas) plays
 *   and exports one frame per canvas frame (the video composition's `frameDuration` on iOS,
 *   `HybridPulsePreview.frameStartMs` on Android), so some source frames are never shown,
 *   possibly the last. Its last output frame is the last canvas frame that starts inside the slot
 *   (whole ms, floored, as both engines cut it), counted from the slot's start as the export
 *   renders it (the iOS preview plays on the whole timeline's grid, the same for a first clip). A
 *   paused iOS seek renders the exact time asked for, so the last source frame's start would show
 *   a frame that playback and the export skip.
 *
 * Rounded up to a whole µs: the iOS preview seeks to the nearest µs and shows the frame at or
 * before it, so a frame start between two µs (18333.3333 ms) rounded down would show the frame
 * before. Android seeks to the start of the frame the time is in (for a clip sped past the canvas
 * rate, the canvas frame it is in), which a µs later still is.
 */
export function lastFrameAt(
  edit: { startMs: number; endMs: number; speed: number },
  slotStartMs: number,
  frameMs: number,
  canvasFrameMs = 0,
): number {
  const startMs = snapToFrame(edit.startMs, frameMs);
  const frames = Math.max(1, Math.round((snapToFrame(edit.endMs, frameMs) - startMs) / frameMs));
  // As Android's `spedPastCanvas`.
  const spedPastCanvas = canvasFrameMs > 0 && frameMs / edit.speed < canvasFrameMs - 0.01;
  const slotMs = Math.floor((frames * frameMs) / edit.speed + 1e-6);
  const at =
    slotStartMs +
    (spedPastCanvas
      ? Math.max(0, Math.ceil(slotMs / canvasFrameMs - 1e-6) - 1) * canvasFrameMs
      : ((frames - 1) * frameMs) / edit.speed);
  return Math.ceil(at * 1000 - 1e-6) / 1000;
}

/** A playhead kept on a moment of a clip's source while the clips change (`playheadAtSource`). */
export type KeptPlayhead = {
  id: string;
  /** Its file and place: an Undo of a split hands the moment to the rejoined original. */
  uri?: string;
  index?: number;
  sourceMs: number;
  until: number;
  /** Where it was put on the clips' layout; null until then. */
  placedMs: number | null;
  /** A Split's right half, not among the clips until its commit shows: waited for, not lapsed. */
  arriving?: boolean;
};

/**
 * A Split keeps the playhead on its cut, the right half's first frame. It's kept from the tap, so
 * it's placed on the halves whether their rows or the split's receipt come first.
 */
export function keptAtSplit(split: { sourceMs: number; rightId: string }): KeptPlayhead {
  return {
    id: split.rightId,
    sourceMs: split.sourceMs,
    until: Infinity,
    placedMs: null,
    arriving: true,
  };
}

type KeptStep = { keep: KeptPlayhead | null; at: number | null };

/**
 * On a change of the clips: where the kept playhead goes on their layout, which is the clips'
 * lengths until the rebuilt preview reports its starts, and what's kept to place it again then.
 */
export function placeKept(
  k: KeptPlayhead,
  clips: Parameters<typeof playheadAtSource>[0],
  layout: { starts: readonly number[]; totalMs: number },
  frameMs: readonly number[],
  now: number,
  canvasFrameMs = 0,
): KeptStep {
  if (k.placedMs !== null) return { keep: k, at: null };
  const at = now > k.until ? null : playheadAtSource(clips, layout, k, frameMs, canvasFrameMs);
  if (at === null) return { keep: k.arriving && now <= k.until ? k : null, at: null };
  return { keep: { ...k, arriving: false, placedMs: at, until: now + 3000 }, at };
}

/**
 * Once the rebuilt preview reports these clips' starts: where the placed playhead goes on them,
 * unless it was moved since (`timeMs` isn't where it was placed) or the clip never showed up.
 */
export function settleKept(
  k: KeptPlayhead,
  clips: Parameters<typeof playheadAtSource>[0],
  layout: { starts: readonly number[]; totalMs: number },
  frameMs: readonly number[],
  now: number,
  timeMs: number,
  canvasFrameMs = 0,
): KeptStep {
  if (k.placedMs === null) return { keep: k, at: null };
  const at = playheadAtSource(clips, layout, k, frameMs, canvasFrameMs);
  if (at === null && now <= k.until) return { keep: k, at: null };
  if (at === null || now > k.until || Math.abs(timeMs - k.placedMs) >= 0.5) {
    return { keep: null, at: null };
  }
  return { keep: null, at: at === k.placedMs ? null : at };
}
