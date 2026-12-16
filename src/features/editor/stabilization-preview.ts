import type { MergeClip } from '@mieweb/pulse-editor';
import type { TrackingFrame } from '../../../modules/pulse-callout-detector';
import { calloutCanvasProjection } from '@/core/media/callout-point';
import { previewPoint } from '@/core/media/stabilization-camera';
import {
  readStabilizationGeometry,
  type StabilizationGeometry,
} from '@/core/media/stabilization-follow';
import { sourceAtTime, type ClipWindow } from '@/utils/segment-window';
import type { TrackingDetails } from './stabilization-stamp';

type Size = { width: number; height: number };
type Point = { x: number; y: number };

/** Coordinates belong to one reference picture. A trim can move the editable
 * reference without changing the saved picture used for diagnostics. */
export function referencePoint(
  selected: Point | null,
  saved: Point | undefined,
  referenceChanged: boolean,
) {
  if (selected) return selected;
  if (referenceChanged) return null;
  return saved ?? { x: 0.5, y: 0.5 };
}

/** A recalculation measures the subject, not the framing of an older movie. */
export function savedRenderCrops(
  frames: TrackingDetails['frames'],
  recipe: string | null | undefined,
  originalCrops?: TrackingDetails['crops'],
) {
  try {
    const geometry = readStabilizationGeometry(recipe);
    return geometry ? renderedCrops(frames, geometry) : (originalCrops ?? null);
  } catch {
    // An unreadable crop path must not prevent inspection of confidence or references.
    return null;
  }
}

// Compact crop paths omit consecutive identical transforms. Align them with
// recalculated measurements using the same held-crop rule as the encoders.
export function renderedCrops(
  frames: readonly Readonly<TrackingFrame>[],
  { crops }: StabilizationGeometry,
) {
  let index = 0;
  return frames.map(([ms, , , , locked]) => {
    while (crops[index + 1]?.ms <= ms) index++;
    const crop = crops[index];
    return { ...crop, ms, h: crop.w, locked };
  });
}

/** The retained and rendered files share a source clock. Both go through the same
 * timeline edit, with only the stabilized pane supplying sound. */
export function stabilizationPreview(
  edit: MergeClip,
  source: { uri: string; window: ClipWindow; fps: number },
  render: string,
  dimensions: Size,
  canvas: Size,
) {
  const project = calloutCanvasProjection(
    canvas.width / canvas.height,
    { ...dimensions, rotation: 0 },
    edit,
  );
  const { startMs, endMs } = source.window;
  const frameMs = source.fps > 0 ? 1000 / source.fps : 0;
  return {
    original: [{ ...edit, uri: source.uri, muted: true }],
    stabilized: [{ ...edit, uri: render }],
    durationMs: (endMs - startMs) / edit.speed + (edit.holdEndMs ?? 0),
    sourceMs: (elapsedMs: number) =>
      Math.max(startMs, Math.min(endMs - 0.001, sourceAtTime(edit, 0, elapsedMs, frameMs))),
    marker(point: { x: number; y: number }, crop: Parameters<typeof previewPoint>[1]) {
      // Stabilization is baked into the upright file before the timeline's edits.
      const p = previewPoint(point, crop, dimensions.width / dimensions.height);
      const pixel = project?.(p.x, p.y);
      return pixel?.visible ? pixel : null;
    },
  };
}
