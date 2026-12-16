import type { TrackingFrame } from '../../../modules/pulse-callout-detector';

// Bump the algorithm version whenever tracking, smoothing or framing semantics change.
export const stabilizationAlgorithm = {
  name: 'pulse-landmark-stabilization',
  version: 10,
  cameraSmoothingMs: 450,
  edgeEaseFraction: 0.025,
  shakeReserve: 0.12,
  motionSmoothingMs: 100,
  maxZoom: 1.5,
  pointMaxZoom: 8,
  sceneSmoothingMs: 350,
  stationaryMs: 100,
  stationaryTolerance: 0.002,
  jumpThreshold: 0.015,
  transitionMs: 240,
} as const;

/** Scores are matcher confidence, not calibrated probabilities. Scene aggregate samples
 * contain synthetic lock flags, so summarize each actual landmark before aggregation. */
export function trackingSummary(point: { x: number; y: number }, frames: readonly TrackingFrame[]) {
  let lockedFrames = 0;
  let total = 0;
  let minimum = 1;
  for (const [, , , confidence, locked] of frames) {
    if (!locked) continue;
    lockedFrames++;
    minimum = Math.min(minimum, confidence);
    total += confidence;
  }
  return {
    point,
    sampledFrames: frames.length,
    lockedFrames,
    minimumLockedConfidence: lockedFrames ? minimum : null,
    meanLockedConfidence: lockedFrames ? total / lockedFrames : null,
  };
}
