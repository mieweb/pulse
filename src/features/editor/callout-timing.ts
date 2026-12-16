import {
  calloutReviewEnd,
  hasAutomaticFollowEnd,
  type Callout,
  type CalloutTime,
} from '@/core/media/callout';
import type { FollowSample, FollowTrack } from '@/core/media/callout-follow';
import { calloutCanvasProjection } from '@/core/media/callout-point';
import {
  projectedFollowSamples,
  readStabilizationGeometry,
  type StabilizationGeometry,
} from '@/core/media/stabilization-follow';
import { REELS_TARGET } from '@/core/media/merge-signature';
import { sampleAt, type OverlayPosition } from '@/features/transcription/overlay-timing';
import { sourceAtTime, timeAtSource, type ParsedEdit } from '@/utils/segment-window';
import { clipIndexAt, type TimelineLayout } from './timeline-geometry';
import type { EditorClip } from './use-editor-draft';

/** The time window visible on the current draft after trims, speed changes and reordering. */
export type TimelineCallout = Pick<
  Callout,
  'id' | 'type' | 'text' | 'x' | 'y' | 'startMs' | 'endMs' | 'keepLoss'
> & {
  samples?: readonly TimelineSample[];
  motion?: readonly OverlayPosition[];
  review?: { startMs: number; endMs: number }[];
  terminalLossMs?: number;
  /** Confidence and retargeting remain available through the analyzed tail. */
  reviewEndMs?: number;
};
// Sample visibility describes the point's crop for editing. Motion describes what is painted.
type TimelineSample = OverlayPosition & { confidence: number; locked: boolean };
type LayoutEdit = Pick<ParsedEdit, 'startMs' | 'speed'> &
  Partial<Pick<ParsedEdit, 'rotation' | 'flipped' | 'crop'>>;

export function timelineFollowSample(arrow: TimelineCallout, ms: number) {
  if (!arrow.samples || !inCalloutReviewRange(arrow, ms)) return undefined;
  return sampleAt(arrow.samples, ms);
}

/** A selection made at Review loss is a valid reference for another tracking pass. */
export function inCalloutReviewRange(arrow: TimelineCallout, ms: number) {
  return ms >= arrow.startMs && ms < (arrow.reviewEndMs ?? arrow.endMs);
}

const TEMPORARY_LOSS_HOLD_MS = 1000;
export const REVIEW_MARKER_WIDTH = 16;

/** A fully lost copy has a review marker at its start instead of a duration bar. */
export function calloutLaneTime(arrow: TimelineCallout, ms: number, zoom: number) {
  if (arrow.startMs === arrow.endMs && arrow.terminalLossMs !== undefined) {
    const offset = (ms - arrow.startMs) * zoom;
    const hitSlop = (44 - REVIEW_MARKER_WIDTH) / 2;
    return offset >= -hitSlop && offset < REVIEW_MARKER_WIDTH + hitSlop ? arrow.startMs : undefined;
  }
  return ms >= arrow.startMs && ms < arrow.endMs ? ms : undefined;
}

/** Project the source PTS onto this copy's visible trim. Preserve which picture was already
 * displayed at the in-point. Unanalyzed extensions are unlocked and need review. */
function layoutFollow(
  follow: FollowTrack,
  edit: LayoutEdit,
  startMs: number,
  endMs: number,
  time: (sourceMs: number) => number,
  heldSourceEnd: number | undefined,
  keepLoss: boolean,
  geometry: StabilizationGeometry | null,
) {
  const project = calloutCanvasProjection(
    REELS_TARGET.targetWidth / REELS_TARGET.targetHeight,
    follow.video,
    {
      rotation: ((4 - (edit.rotation ?? 0)) % 4) * 90,
      flipped: edit.flipped ?? false,
      crop: edit.crop,
    },
  );
  if (!project) return undefined;
  const source = projectedFollowSamples(follow, geometry);
  const samples: TimelineSample[] = [];
  const append = (ms: number, sample: FollowSample, covered: boolean) => {
    if (ms >= endMs) return;
    const [, x, y, confidence, locked] = sample;
    const state = {
      ms: Math.max(startMs, ms),
      ...project(x, y),
      confidence: covered ? confidence : 0,
      locked: covered && locked,
    };
    if (samples.length && samples[samples.length - 1].ms === state.ms) samples.pop();
    samples.push(state);
  };
  const first = source[0];
  append(startMs, first, false);
  let last = first;
  let leadingLossMs: number | undefined;
  // A narration hold repeats the picture immediately before the source out-point.
  // A longer saved path can contain real pictures from beyond a later trim.
  const sourceEnd = Math.min(follow.endMs, heldSourceEnd ?? Infinity);
  for (const sample of source) {
    if (sample[0] >= sourceEnd) break;
    last = sample;
    const ms = time(Math.max(follow.startMs, sample[0]));
    if (ms <= startMs) {
      // Confidence uses the latest held sample at the in-point. The visibility deadline
      // uses the first PTS of its uninterrupted loss, which can precede this clip.
      if (sample[4]) leadingLossMs = undefined;
      else leadingLossMs ??= time(sample[0]);
    }
    append(ms, sample, true);
  }
  append(time(follow.endMs), last, false);

  const motion: OverlayPosition[] = [];
  const review: { startMs: number; endMs: number }[] = [];
  let terminalLossMs: number | undefined;
  const paint = (ms: number, { x, y }: TimelineSample, visible: boolean) => {
    const previous = motion[motion.length - 1];
    if (
      !previous ||
      visible !== previous.visible ||
      (visible && (x !== previous.x || y !== previous.y))
    )
      motion.push({ ms, x, y, visible });
  };
  let i = 0;
  while (i < samples.length) {
    const point = samples[i++];
    if (point.locked) {
      paint(point.ms, point, point.visible);
      continue;
    }
    // Confidence can change repeatedly within one loss. Its hold starts with the first
    // lost picture, and can expire between two source PTS on the final playback clock.
    const lossStart = i - 1;
    while (i < samples.length && !samples[i].locked) i++;
    const returnMs = samples[i]?.ms;
    review.push({ startMs: point.ms, endMs: returnMs ?? endMs });
    if (returnMs === undefined) {
      // A return outside this edited shot cannot restore the target in this shot.
      terminalLossMs = point.ms;
      paint(point.ms, point, false);
    } else {
      const lossMs = point.ms === startMs ? (leadingLossMs ?? point.ms) : point.ms;
      const hideAt = lossMs + TEMPORARY_LOSS_HOLD_MS;
      // Fractional source PTS exactly one second apart can differ by a rounding unit.
      const hide = !keepLoss && returnMs - hideAt > Number.EPSILON * returnMs;
      // A held source location can move in and out of a changing stabilization crop.
      for (let j = lossStart; j < i; j++) {
        const held = samples[j];
        if (hide && held.ms >= hideAt && j > lossStart) break;
        paint(held.ms, held, held.visible && (!hide || held.ms < hideAt));
      }
      if (hide && point.ms < hideAt) paint(hideAt, point, false);
    }
  }
  return { samples, motion, review, terminalLossMs };
}

export function layoutCallouts(
  saved: readonly Callout[],
  clips: readonly {
    id: string;
    edit: LayoutEdit;
    stabilization?: string | null;
    merge?: { endMs?: number; holdEndMs?: number };
  }[],
  layout: { starts: readonly number[]; totalMs: number },
  frameMs: readonly number[] = [],
): TimelineCallout[] {
  const geometry = new Map<string, StabilizationGeometry | null>();
  return saved.flatMap((callout) => {
    const i = clips.findIndex((clip) => clip.id === callout.clipId);
    if (i < 0) return [];
    const origin = layout.starts[i];
    const end = layout.starts[i + 1] ?? layout.totalMs;
    const frame = callout.frameMs ?? frameMs[i];
    // A nonzero window starts on the native source frame. Wait for an old callout's
    // source rate instead of briefly showing it against the unsnapped trim.
    if (clips[i].edit.startMs > 0 && !(frame > 0)) return [];
    const clip = clips[i];
    const motionEnd = end - (clip.merge?.holdEndMs ?? 0);
    const heldAt = callout.holdAtMs;
    const time = (ms: number) => {
      if (heldAt !== undefined && ms >= heldAt) {
        if (heldAt === clip.merge?.endMs) return motionEnd + ms - heldAt;
        // A different out-point can still display the motion preceding this saved hold.
        ms = heldAt;
      }
      return Math.min(motionEnd, timeAtSource(clip.edit, origin, ms, frame));
    };
    const startMs = Math.max(origin, time(callout.startMs));
    const authoredEnd = Math.min(end, time(callout.endMs));
    const reviewEndMs = Math.min(end, time(calloutReviewEnd(callout)));
    if (reviewEndMs <= startMs) return [];
    const { id, x, y, type, text, follow, keepLoss } = callout;
    if (follow && clip.stabilization && !geometry.has(clip.id)) {
      try {
        geometry.set(clip.id, readStabilizationGeometry(clip.stabilization));
      } catch {
        // Import checks this path. If a local recipe is damaged, never paint
        // an unprojected target or prevent the rest of the draft from opening.
        return [];
      }
    }
    const tracking = follow
      ? layoutFollow(
          follow,
          clip.edit,
          startMs,
          reviewEndMs,
          time,
          heldAt,
          keepLoss === true,
          geometry.get(clip.id) ?? null,
        )
      : undefined;
    const endMs =
      hasAutomaticFollowEnd(callout) && tracking?.terminalLossMs !== undefined
        ? tracking.terminalLossMs
        : authoredEnd;
    return [
      {
        id,
        type,
        text,
        x,
        y,
        startMs,
        endMs: Math.max(startMs, endMs),
        ...tracking,
        ...(tracking && { reviewEndMs, keepLoss }),
      },
    ];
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

/** Map a playhead or trim handle to the moving source or to an offset on its held frame. */
export function calloutTimeAtOffset(
  { clip, offsetMs, beatMs }: CalloutAnchor,
  frameMs: number,
): CalloutTime {
  const hold = clip.merge?.holdEndMs ?? 0;
  const motionMs = beatMs - hold;
  const out = clip.merge?.endMs ?? clip.sourceMs;
  if (hold > 0 && offsetMs >= motionMs) return { ms: out + (offsetMs - motionMs), holdAtMs: out };
  const source = sourceAtTime(clip.edit, 0, offsetMs, frameMs);
  return { ms: Math.max(0, Math.min(hold > 0 ? out : clip.sourceMs, source)) };
}

/** Capture the timeline position immediately; convert it only once the source grid is known. */
export function calloutSourceWindow({ clip, offsetMs, beatMs }: CalloutAnchor, frameMs: number) {
  if (!(frameMs > 0) || !Number.isFinite(frameMs)) return null;
  const { ms: startMs } = calloutTimeAtOffset({ clip, offsetMs, beatMs }, frameMs);
  const { ms: endMs, holdAtMs } = calloutTimeAtOffset({ clip, offsetMs: beatMs, beatMs }, frameMs);
  return endMs > startMs
    ? { clip, startMs, endMs, frameMs, ...(holdAtMs !== undefined && { holdAtMs }) }
    : null;
}
