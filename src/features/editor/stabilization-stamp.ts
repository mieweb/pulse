import type {
  ReferenceTrackingFrame,
  TrackingFrame,
} from '../../../modules/pulse-callout-detector';
import type { stabilizationCrops } from '@/core/media/stabilization';
import { stabilizationAlgorithm } from '@/core/media/stabilization-provenance';

export type TrackingDetails = {
  frames: readonly Readonly<TrackingFrame>[];
  tracks: ReferenceTrackingFrame[][];
  /** A measurement made after rendering may have no record of the actual framing. */
  crops: ReturnType<typeof stabilizationCrops> | null;
  bins: number[];
};

export function trackingStamp(details: TrackingDetails, recalculated: boolean) {
  return {
    version: 1,
    algorithm: stabilizationAlgorithm,
    recalculated,
    ...details,
    // JSON arrays discard named properties. Store both native matcher outputs explicitly.
    tracks: details.tracks.map((track) =>
      track.map((sample) => ({
        sample: [...sample] as TrackingFrame,
        recentReference: sample.recentReference,
        motion: sample.motion,
      })),
    ),
  };
}

export function readTrackingStamp(
  value: ReturnType<typeof trackingStamp> | undefined,
): TrackingDetails | null {
  if (
    value?.version !== 1 ||
    !Array.isArray(value.frames) ||
    !value.frames.length ||
    (!(value.recalculated === true && value.crops === null) &&
      (!Array.isArray(value.crops) || value.crops.length !== value.frames.length)) ||
    !Array.isArray(value.bins) ||
    !Array.isArray(value.tracks) ||
    !value.tracks.length
  )
    return null;
  const sampleValid = (s: readonly unknown[]) =>
    Array.isArray(s) &&
    s.length === 5 &&
    s.slice(0, 4).every(Number.isFinite) &&
    typeof s[4] === 'boolean';
  if (
    !value.frames.every(sampleValid) ||
    !value.bins.every(Number.isFinite) ||
    (value.crops !== null &&
      !value.crops.every(
        (c) => c && [c.ms, c.x, c.y, c.w, c.h].every(Number.isFinite) && c.w > 0,
      )) ||
    !value.tracks.every(
      (t) => Array.isArray(t) && t.length && t.every((f) => f && sampleValid(f.sample)),
    )
  )
    return null;
  return {
    ...value,
    tracks: value.tracks.map((t) =>
      t.map(({ sample, recentReference, motion }) =>
        Object.assign([...sample] as TrackingFrame, { recentReference, motion }),
      ),
    ),
  };
}
