import type { Segment } from '@/db/schema';
import { NORMALIZE_TARGET_FPS } from './import-normalization';
import { WHOLE_MS_BEFORE_FRAME } from '@/utils/engine-rounding';

// Draft-global timeline math for the editor, export and upload. A clip's edit is stored as
// settings (`editState`) and applied at play/export time — the editor's preview plays the
// ORIGINAL through the edit's window, speed and geometry, and the export's merge renders it
// once. Three kinds of clip resolve through `clipRender`:
//   - unedited: the original, whole;
//   - edited: the original, with `editState` applied;
//   - legacy baked (edited before settings were stored): the baked `editedFilename`, whole.
// Source time vs timeline time: a clip plays source [inMs, outMs] at `speed`, so it occupies
// `(outMs - inMs) / speed` of the timeline, followed by any recorded frame hold. The SQL in src/db/drafts.ts (`draftListQuery`)
// mirrors `effMs` through `edited_duration_ms`, which holds that timeline length for edits.

/** Crop rect, normalized 0–1 to the displayed frame after rotation/flip. */
export type ClipCrop = { x: number; y: number; w: number; h: number };

/** The source interval a split clip owns, retained when its edits are reset. */
export type ClipWindow = { startMs: number; endMs: number };

/** What the player / export must do to show a clip as edited. */
export type ClipRender = {
  /** Media file to play (relative path). */
  file: string;
  /** Source window, ms. */
  inMs: number;
  outMs: number;
  speed: number;
  muted: boolean;
  /** Counter-clockwise quarter turns, 0–3 (then `flipped` mirrors horizontally). */
  rotation: number;
  flipped: boolean;
  crop: ClipCrop | null;
};

/** Playback projections can omit captions, overlays and other unrelated segment metadata. */
export type SegmentPlayback = Pick<
  Segment,
  | 'originalFilename'
  | 'editedFilename'
  | 'durationMs'
  | 'editedDurationMs'
  | 'editState'
  | 'holdEndMs'
>;

/** The rendering-relevant part of an `editState` — everything but undo/redo history. */
export type ParsedEdit = Omit<ClipRender, 'file' | 'inMs' | 'outMs'> & {
  startMs: number;
  endMs: number;
  baseWindow?: ClipWindow & { holdEndMs?: number; holdAtMs?: number };
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseWindow(v: unknown): ParsedEdit['baseWindow'] {
  if (typeof v !== 'object' || v === null) return undefined;
  const { startMs, endMs, holdEndMs, holdAtMs } = v as Record<string, unknown>;
  return isNum(startMs) && isNum(endMs) && startMs >= 0 && endMs > startMs
    ? {
        startMs,
        endMs,
        ...(isNum(holdEndMs) &&
          Number.isSafeInteger(holdEndMs) &&
          holdEndMs >= 0 && {
            holdEndMs,
            ...(isNum(holdAtMs) && holdAtMs > startMs && holdAtMs <= endMs && { holdAtMs }),
          }),
      }
    : undefined;
}

/** Keep a trim inside its split interval; a disjoint window falls back to that interval. */
function boundedWindow(startMs: number, endMs: number, baseWindow: ClipWindow): ClipWindow {
  const start = Math.max(startMs, baseWindow.startMs);
  const end = Math.min(endMs, baseWindow.endMs);
  return start < end ? { startMs: start, endMs: end } : { ...baseWindow };
}

function parseCrop(v: unknown): ClipCrop | null {
  if (typeof v !== 'object' || v === null) return null;
  const { x, y, w, h } = v as Record<string, unknown>;
  if (!isNum(x) || !isNum(y) || !isNum(w) || !isNum(h)) return null;
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.001 || y + h > 1.001) return null;
  return { x, y, w, h };
}

// `editState` strings are parsed on every timeline read (cursor, bar, playhead maths run per
// frame), so parses are memoized by string. Bounded so a long session can't grow it forever.
const parseCache = new Map<string, ParsedEdit | null>();
const PARSE_CACHE_LIMIT = 256;

/**
 * The rendering fields of an `editState`, or null when it's missing or unusable (the clip
 * then plays as unedited — the editor treats a bad state the same way).
 */
export function parseEdit(editState: string | null | undefined): ParsedEdit | null {
  if (!editState) return null;
  const cached = parseCache.get(editState);
  if (cached !== undefined) return cached;
  let parsed: ParsedEdit | null = null;
  try {
    const o: unknown = JSON.parse(editState);
    if (typeof o === 'object' && o !== null) {
      const {
        startMs,
        endMs,
        rotation,
        flipped,
        crop,
        muted,
        speed,
        baseWindow: rawBase,
      } = o as Record<string, unknown>;
      if (
        isNum(startMs) &&
        isNum(endMs) &&
        startMs >= 0 &&
        endMs > startMs &&
        isNum(rotation) &&
        rotation >= 0 &&
        rotation <= 3 &&
        isNum(speed) &&
        speed >= 0.25 &&
        speed <= 4
      ) {
        const baseWindow = parseWindow(rawBase);
        parsed = {
          ...(baseWindow ? boundedWindow(startMs, endMs, baseWindow) : { startMs, endMs }),
          rotation: Math.round(rotation),
          flipped: flipped === true,
          crop: parseCrop(crop),
          muted: muted === true,
          speed,
          ...(baseWindow && { baseWindow }),
        };
      }
    }
  } catch {
    parsed = null;
  }
  if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.clear();
  parseCache.set(editState, parsed);
  return parsed;
}

/** Native picture windows end on a frame. Keep the final microphone sample inside the beat. */
export function narratedStillMs(audioMs: number): number {
  const frames = Math.ceil((audioMs * NORMALIZE_TARGET_FPS) / 1000);
  return Math.round((frames * 1000) / NORMALIZE_TARGET_FPS);
}

export const STILL_FALLBACK_MS = 3000;

/** A photo's silent movie can be resized independently of the retained stabilization source. */
export function canStabilizeBeat(s: Segment): boolean {
  return !s.stillImage;
}

/** A whole photo can resize. A saved final-frame hold has its own narration clock. */
export function canNarrateStill(s: Segment): s is Segment & { stillImage: string } {
  if (!s.stillImage || s.editedFilename || (s.holdEndMs ?? 0) > 0) return false;
  // Earlier builds allowed stabilized photos. Extend their last frame like video
  // so the rendered movie and retained input keep the same source clock.
  if (s.stabilization || s.stabilizationSource) return false;
  const edit = parseEdit(s.editState);
  return (
    !s.editState ||
    (!!edit &&
      !edit.baseWindow &&
      edit.speed === 1 &&
      edit.startMs === 0 &&
      edit.endMs === s.durationMs)
  );
}

// A legacy edit plays its baked movie. Keep the original edit string intact (including
// opaque legacy history) and never reapply the original transforms to that movie.
function bakedMute(
  s: SegmentPlayback,
): { bakedAudioMuted: true; prior: string | null } | undefined {
  if (!s.editedFilename || !s.editState) return;
  try {
    const value = JSON.parse(s.editState);
    if (
      value?.bakedAudioMuted === true &&
      (value.prior === null || typeof value.prior === 'string')
    )
      return value;
  } catch {
    // Legacy edit states can be opaque.
  }
}

export function bakedAudioEdit(s: Segment, muted: boolean): string | null {
  const marker = bakedMute(s);
  if (marker) return muted ? s.editState : marker.prior;
  return muted ? JSON.stringify({ bakedAudioMuted: true, prior: s.editState }) : s.editState;
}

/** How to play / render this clip (see the header for the three kinds). */
export function clipRender(s: SegmentPlayback): ClipRender {
  const edit = s.editedFilename ? null : parseEdit(s.editState);
  if (edit) {
    return {
      file: s.originalFilename,
      // The saved window, clamped to the source (a shorter re-imported original can't leave the
      // out-point past its end).
      inMs: Math.min(edit.startMs, s.durationMs),
      outMs: Math.min(edit.endMs, s.durationMs),
      speed: edit.speed,
      muted: edit.muted,
      rotation: edit.rotation,
      flipped: edit.flipped,
      crop: edit.crop,
    };
  }
  return {
    file: s.editedFilename ?? s.originalFilename,
    inMs: 0,
    outMs: s.editedFilename ? (s.editedDurationMs ?? s.durationMs) : s.durationMs,
    speed: 1,
    muted: !!bakedMute(s),
    rotation: 0,
    flipped: false,
    crop: null,
  };
}

/** The clip's media file (the original, or a legacy baked edit). */
export const effFile = (s: Segment) => clipRender(s).file;

/** The clock used after restoring the original file. Existing 0027 anchors keep the old lineage
 * for the baked movie and all split descendants that still play that movie. A reserved prefix
 * distinguishes the original even after copying its files and rows under new names. */
export function originalVoiceoverLineage(
  s: Pick<Segment, 'id' | 'editedFilename' | 'originalFilename' | 'voiceoverLineage'>,
): string | null | undefined {
  return s.editedFilename && s.editedFilename !== s.originalFilename
    ? `original:${s.voiceoverLineage ?? s.id}`
    : s.voiceoverLineage;
}
/** A held frame belongs to the final sample of this particular source window. */
export const sameHoldFrame = (before: Segment, after: Segment) =>
  (before.voiceoverLineage ?? before.id) === (after.voiceoverLineage ?? after.id) &&
  clipRender(before).outMs === clipRender(after).outMs;

/** A baked movie's audio override wraps the edit that owns its picture hold. */
export function pictureBaseWindow(s: Segment) {
  const marker = bakedMute(s);
  return parseEdit(marker ? marker.prior : s.editState)?.baseWindow;
}

/** The part of the visible freeze that the picture owns independently of any recording. */
export function retainedPictureHold(s: Segment): number {
  const base = pictureBaseWindow(s);
  return base && (base.holdAtMs ?? base.endMs) === clipRender(s).outMs ? (base.holdEndMs ?? 0) : 0;
}

/** Store a freeze at the pictured out-point without restricting future trims to the current edit. */
export function editWithPictureHold(s: Segment, holdEndMs: number): string {
  const { outMs } = clipRender(s);
  const marker = bakedMute(s);
  const defaults = segmentDefaults(marker ? { ...s, editState: marker.prior } : s);
  const base = defaults.baseWindow ?? defaults;
  const editState = JSON.stringify({
    ...(!s.editedFilename && s.editState && parseEdit(s.editState)
      ? JSON.parse(s.editState)
      : { v: 1, ...defaults }),
    baseWindow: {
      startMs: base.startMs,
      endMs: base.endMs,
      holdEndMs,
      ...(outMs !== base.endMs && { holdAtMs: outMs }),
    },
  });
  return marker ? JSON.stringify({ ...marker, prior: editState }) : editState;
}

/** A split or project cut keeps the picture-owned portion visible in this particular piece. */
export function retainedBaseWindow(s: Segment, window: ClipWindow, holdMs = s.holdEndMs) {
  const holdEndMs =
    window.endMs === clipRender(s).outMs ? Math.min(retainedPictureHold(s), holdMs ?? 0) : 0;
  return holdEndMs ? { ...window, holdEndMs } : window;
}

/** Source in-point, ms. */
export const inMs = (s: Segment) => clipRender(s).inMs;
/** Source out-point, ms. */
export const outMs = (s: Segment) => clipRender(s).outMs;
/** What the clip contributes to the draft's timeline, ms: its window at its speed. */
export const effMs = (s: SegmentPlayback) => {
  const r = clipRender(s);
  return Math.max(0, (r.outMs - r.inMs) / r.speed) + (s.holdEndMs ?? 0);
};

/** Timeline length of an edit, ms — what `edited_duration_ms` stores for an edited clip. */
export function editTimelineMs(editState: string): number | null {
  const e = parseEdit(editState);
  return e ? Math.round((e.endMs - e.startMs) / e.speed) : null;
}

/**
 * An `editState` reduced to what changes the rendered video, in a fixed key order — no undo/redo
 * history, crop rounded — so it is stable as a cache key and small to pass to `merge()`.
 * Null when the state is unusable.
 */
export function canonicalEdit(editState: string | null | undefined): string | null {
  const e = parseEdit(editState);
  if (!e) return null;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  return JSON.stringify({
    v: 1,
    startMs: e.startMs,
    endMs: e.endMs,
    rotation: e.rotation,
    flipped: e.flipped,
    crop: e.crop && {
      x: round(e.crop.x),
      y: round(e.crop.y),
      w: round(e.crop.w),
      h: round(e.crop.h),
    },
    muted: e.muted,
    speed: e.speed,
    ...(e.baseWindow && { baseWindow: e.baseWindow }),
  });
}

/** Whole source, or the half a split owns, with default transforms and playback settings. */
export function segmentDefaults(s: Segment): ParsedEdit {
  const baseWindow = s.editedFilename ? undefined : parseEdit(s.editState)?.baseWindow;
  return {
    startMs: baseWindow?.startMs ?? 0,
    endMs:
      baseWindow?.endMs ?? (s.editedFilename ? (s.editedDurationMs ?? s.durationMs) : s.durationMs),
    rotation: 0,
    flipped: false,
    crop: null,
    muted: !!bakedMute(s),
    speed: 1,
    ...(baseWindow && { baseWindow }),
  };
}

/** Reset preserves a split's source bounds; an ordinary clip can clear its edit entirely. */
export function resetSegmentEdit(s: Segment): string | null {
  const edit = segmentDefaults(s);
  return edit.baseWindow ? canonicalEdit(JSON.stringify(edit)) : null;
}

/** Normalize a raw save/reset without allowing it to erase or expand a split's source bounds. */
export function segmentEditValue(s: Segment, value: string | null | undefined): string | null {
  if (value == null) return resetSegmentEdit(s);
  const edit = parseEdit(value);
  if (!edit) throw new Error('Unusable clip edit');
  const baseWindow = s.editedFilename ? undefined : parseEdit(s.editState)?.baseWindow;
  // Raw editor states may carry fields outside the render settings (including older per-clip
  // history). Preserve that existing storage contract; only a split's bounds need normalizing.
  if (!baseWindow) return value;
  const bounded = canonicalEdit(JSON.stringify({ ...edit, baseWindow }))!;
  return JSON.stringify({ ...JSON.parse(value), ...JSON.parse(bounded) });
}

/** Timeline milliseconds treated as an existing boundary, not a new split fragment. */
export const SPLIT_BOUNDARY_TOLERANCE_MS = 1;

/**
 * `ms` on the nearest whole source frame (`frameMs` long), as the preview and export cut a trimmed
 * window on this platform (`WHOLE_MS_BEFORE_FRAME`); unchanged when `frameMs` is 0 (unknown).
 * Whole microseconds, so 30 × (1000 / 30) is 1000, not 1000.0000000000001.
 */
export function snapToFrame(ms: number, frameMs: number): number {
  'worklet';
  if (!(frameMs > 0)) return ms;
  const at = WHOLE_MS_BEFORE_FRAME ? Math.round(ms) : ms;
  return Math.round(Math.round(at / frameMs) * frameMs * 1000) / 1000;
}

/**
 * The source moment under `timeMs` in a clip whose slot starts at `slotStartMs`, as the preview
 * plays it: its slot begins at the window start snapped to a whole frame, not the stored start.
 * The editor's clip starts are the preview's, so conversions against them use this origin.
 */
export function sourceAtTime(
  edit: { startMs: number; speed: number },
  slotStartMs: number,
  timeMs: number,
  frameMs = 0,
): number {
  'worklet';
  return snapToFrame(edit.startMs, frameMs) + (timeMs - slotStartMs) * edit.speed;
}

/** The inverse of `sourceAtTime`. */
export function timeAtSource(
  edit: { startMs: number; speed: number },
  slotStartMs: number,
  sourceMs: number,
  frameMs = 0,
): number {
  'worklet';
  return slotStartMs + (sourceMs - snapToFrame(edit.startMs, frameMs)) / edit.speed;
}

/**
 * Whether `sourceMs` cuts `[startMs, endMs]` into two halves that both play. Each half must be
 * longer than `SPLIT_BOUNDARY_TOLERANCE_MS` plus `frameMs` (one source frame) on the timeline.
 *
 * Why a frame: both preview/merge engines cut a trimmed window on whole source frames
 * (pulse-editor `MergePlan.window` on Android, `Timeline.trimRange` on iOS) and report clip
 * starts in whole ms, and the editor's playhead positions come from those reports. After a cut,
 * the engine's boundary sits up to one source frame (plus that ms) away from the exact playhead,
 * so converting the unchanged playhead back to source time lands up to a frame inside a half.
 * A cut closer than a frame to an edge would also round onto that edge, and the engine pads such
 * a fragment to a whole frame, lengthening the timeline. `frameMs` is 0 where no frame rule
 * applies (storage), which keeps only the 1 ms guard against empty halves, and NaN in the editor
 * until the clip's frame rate is known, which refuses every cut.
 * Shared by UI worklets, captured anchors and storage; persisted durations round to whole ms.
 */
export function isSplitInterior(
  sourceMs: number,
  startMs: number,
  endMs: number,
  speed: number,
  frameMs = 0,
): boolean {
  'worklet';
  if (!Number.isFinite(sourceMs) || !Number.isFinite(speed) || !(speed > 0)) return false;
  if (!(frameMs >= 0)) return false;
  const minMs = SPLIT_BOUNDARY_TOLERANCE_MS + (frameMs > 0 ? frameMs / speed : 0);
  return (sourceMs - startMs) / speed > minMs && (endMs - sourceMs) / speed > minMs;
}

/** Split the rendered source interval without copying or encoding its underlying media. */
export function splitSegmentAt(
  s: Segment,
  sourceMs: number,
  rightId: string,
): { left: Segment; right: Segment } {
  const { file, inMs, outMs, ...settings } = clipRender(s);
  if (!isSplitInterior(sourceMs, inMs, outMs, settings.speed)) {
    throw new Error('The split point must be inside the clip');
  }
  if (!rightId || rightId === s.id) throw new Error('The split needs a new clip id');
  const durationMs = s.editedFilename ? (s.editedDurationMs ?? s.durationMs) : s.durationMs;
  const half = (id: string, startMs: number, endMs: number): Segment => {
    const editState = canonicalEdit(
      JSON.stringify({
        ...settings,
        startMs,
        endMs,
        baseWindow: retainedBaseWindow(s, { startMs, endMs }),
      }),
    )!;
    return {
      ...s,
      id,
      holdEndMs: endMs === outMs ? s.holdEndMs : null,
      voiceoverLineage: s.voiceoverLineage ?? s.id,
      originalFilename: file,
      durationMs,
      editedFilename: null,
      editedDurationMs: editTimelineMs(editState),
      editState,
    };
  };
  return { left: half(s.id, inMs, sourceMs), right: half(rightId, sourceMs, outMs) };
}

/**
 * What a clip renders to, as a cache key: its file, plus the canonical edit when it has one.
 * Unedited and unmuted legacy-baked clips key on the file alone — the same string as before edits were
 * stored as settings, so their cached exports and transcripts stay valid.
 */
export function renderKey(s: Segment): string {
  const { file, muted } = clipRender(s);
  const hold = s.holdEndMs ? `#hold=${s.holdEndMs}` : '';
  const edit = s.editedFilename ? null : canonicalEdit(s.editState);
  if (edit) return `${file}#${edit}${hold}`;
  if (s.editedFilename && muted) return `${file}#muted${hold}`;
  return (s.stillImage && !s.editedFilename ? `${file}#still=${s.durationMs}` : file) + hold;
}

/**
 * Stable signature of what a segment set renders to, in order. Changes on add/remove/reorder
 * and on any edit (a new render key). Used as the merge cache key (`useExport`) and the
 * merged-transcript staleness key (`draft_transcripts.signature`) so both invalidate in lockstep
 * when the merged timeline moves.
 */
export const segmentSignature = (segments: Segment[]): string => segments.map(renderKey).join('|');

/** The picture heard while recording. Two beats may use the same file independently. */
export function voiceoverPictureSignature(segments: readonly Segment[]): string {
  return JSON.stringify(
    segments.flatMap((s) => {
      const { file, inMs, outMs, speed } = clipRender(s);
      return outMs > inMs
        ? [
            [
              s.id,
              s.voiceoverLineage ?? s.id,
              file,
              inMs,
              outMs,
              speed,
              ...(s.holdEndMs ? [s.holdEndMs] : []),
            ],
          ]
        : [];
    }),
  );
}

/** Draft-global prefix sums: `offsets[i]` = total effective ms before clip `i`. */
export function segmentOffsets(segments: Segment[]): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const s of segments) {
    offsets.push(acc);
    acc += effMs(s);
  }
  return offsets;
}

/**
 * Index of the playable segment containing draft-global `ms` — zero-length clips
 * (e.g. `durationMs: 0` from a failed native read) are skipped, never landed on.
 * Returns -1 when no segment is playable.
 */
export function indexAtGlobalMs(segments: Segment[], offsets: number[], ms: number): number {
  let index = -1;
  for (let i = 0; i < segments.length; i++) {
    if (effMs(segments[i]) <= 0) continue;
    if (offsets[i] <= ms) index = i;
    else break;
  }
  return index;
}
