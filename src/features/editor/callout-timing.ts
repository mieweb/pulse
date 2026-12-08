import {
  calloutReviewEnd,
  hasAutomaticFollowEnd,
  type Callout,
  type CalloutTime,
} from '@/core/media/callout';
import { followSamples, type FollowSample, type FollowTrack } from '@/core/media/callout-follow';
import { calloutCanvasProjection } from '@/core/media/callout-point';
import { REELS_TARGET } from '@/core/media/merge-signature';
import { sampleAt, type OverlayPosition } from '@/features/transcription/overlay-timing';
import { sourceAtTime, timeAtSource, type ParsedEdit } from '@/utils/segment-window';
import { clipIndexAt, type TimelineLayout } from './timeline-geometry';
import type { EditorClip } from './use-editor-draft';

/** The time window visible on the current draft after trims, speed changes and reordering. */
export type TimelineCallout = Pick<
  Callout,
  'id' | 'type' | 'text' | 'x' | 'y' | 'startMs' | 'endMs'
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
  const source = followSamples(follow);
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
  // A narration hold repeats the picture immediately before the source out-point.
  // A longer saved path can contain real pictures from beyond a later trim.
  const sourceEnd = Math.min(follow.endMs, heldSourceEnd ?? Infinity);
  for (const sample of source) {
    if (sample[0] >= sourceEnd) break;
    last = sample;
    append(time(Math.max(follow.startMs, sample[0])), sample, true);
  }
  append(time(follow.endMs), last, false);

  // A reacquisition beyond this copy's out-point cannot restore the target in this shot.
  let terminalIndex = samples.length;
  while (terminalIndex > 0 && !samples[terminalIndex - 1].locked) terminalIndex--;
  const terminalLossMs = samples[terminalIndex]?.ms;
  const motion: OverlayPosition[] = [];
  const review: { startMs: number; endMs: number }[] = [];
  for (let i = 0; i < samples.length; i++) {
    const { ms, x, y, locked } = samples[i];
    const visible = samples[i].visible && i < terminalIndex;
    const previous = motion[motion.length - 1];
    if (
      !previous ||
      visible !== previous.visible ||
      (visible && (x !== previous.x || y !== previous.y))
    )
      motion.push({ ms, x, y, visible });
    if (!locked) {
      const end = samples[i + 1]?.ms ?? endMs;
      const prior = review[review.length - 1];
      if (prior?.endMs === ms) prior.endMs = end;
      else review.push({ startMs: ms, endMs: end });
    }
  }
  return { samples, motion, review, terminalLossMs };
}

export function layoutCallouts(
  saved: readonly Callout[],
  clips: readonly {
    id: string;
    edit: LayoutEdit;
    merge?: { endMs?: number; holdEndMs?: number };
  }[],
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
    const { id, x, y, type, text, follow } = callout;
    const tracking = follow
      ? layoutFollow(follow, clip.edit, startMs, reviewEndMs, time, heldAt)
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
        ...(tracking && { reviewEndMs }),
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
