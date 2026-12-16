// All positions are fractions of the upright source dimensions. The renderer
// expands each crop to the full output frame, preserving its aspect ratio.
import type { TrackingFrame } from '../../../modules/pulse-callout-detector';

import { stabilizationAlgorithm as algorithm } from './stabilization-provenance';

type Sample = Readonly<TrackingFrame>;

// Offline previews can look ahead. Average positions on both sides of each timestamp
// so an isolated bad match is attenuated without adding lag to a steady pan.
function smoothLockedPositions(frames: readonly Sample[]): Sample[] {
  const result = [...frames];
  let start = 0;
  while (start < frames.length) {
    if (!frames[start][4]) {
      start++;
      continue;
    }
    let end = start;
    while (end + 1 < frames.length && frames[end + 1][4]) end++;
    let left = start;
    let right = start;
    const position = (ms: number, index: number, axis: 1 | 2) => {
      const a = frames[index];
      const b = frames[Math.min(index + 1, end)];
      const t = b[0] > a[0] ? (ms - a[0]) / (b[0] - a[0]) : 0;
      return a[axis] + t * (b[axis] - a[axis]);
    };
    for (let i = start + 1; i < end; i++) {
      const [ms, , , confidence, locked] = frames[i];
      const radius = Math.min(
        algorithm.motionSmoothingMs,
        ms - frames[start][0],
        frames[end][0] - ms,
      );
      // Integrate the piecewise-linear track over a symmetric time window. Both
      // edges advance monotonically even when sample spacing varies.
      while (left < end && frames[left + 1][0] <= ms - radius) left++;
      while (right < end && frames[right + 1][0] <= ms + radius) right++;
      if (radius <= 0) continue;
      const average = (axis: 1 | 2) => {
        let area = 0;
        let time = ms - radius;
        let value = position(time, left, axis);
        for (let j = left + 1; j <= right; j++) {
          const next = frames[j];
          area += ((value + next[axis]) * (next[0] - time)) / 2;
          time = next[0];
          value = next[axis];
        }
        area += ((value + position(ms + radius, right, axis)) * (ms + radius - time)) / 2;
        return area / (2 * radius);
      };
      result[i] = [ms, average(1), average(2), confidence, locked];
    }
    start = end + 1;
  }
  return result;
}

export function stabilizationCrops(
  frames: readonly Sample[],
  anchor: { x: number; y: number },
  strength: number,
  maxZoom: number = algorithm.maxZoom,
) {
  if (
    !Number.isFinite(strength) ||
    strength < 0 ||
    strength > 1 ||
    !Number.isFinite(maxZoom) ||
    maxZoom < 1
  ) {
    throw new RangeError('Invalid stabilization settings.');
  }
  // At crop size s, keeping the subject at anchor a requires a crop origin
  // p - s*a. Constrain it to [0, 1-s] on both axes throughout the shot.
  let size = 1;
  let x = anchor.x;
  let y = anchor.y;
  let previousMs = frames[0]?.[0] ?? 0;
  let quietSince = previousMs;
  let lost = false;
  let transition: { ms: number; x: number; y: number } | undefined;
  const samples = smoothLockedPositions(frames).map(([ms, px, py, , locked]) => {
    if (locked) {
      const targetX = anchor.x + strength * (px - anchor.x);
      const targetY = anchor.y + strength * (py - anchor.y);
      const distance = Math.hypot(targetX - x, targetY - y);
      // A held tracker can move straight to a different match on reacquisition.
      // Ease that discontinuity, including when the matcher kept reporting a lock.
      if (
        lost ||
        (!transition &&
          previousMs - quietSince >= algorithm.stationaryMs &&
          distance > algorithm.jumpThreshold)
      ) {
        transition = { ms: previousMs, x, y };
      }
      if (transition) {
        const t = Math.min(1, (ms - transition.ms) / algorithm.transitionMs);
        const weight = t * t * (3 - 2 * t);
        x = transition.x + weight * (targetX - transition.x);
        y = transition.y + weight * (targetY - transition.y);
        if (t === 1) transition = undefined;
      } else {
        x = targetX;
        y = targetY;
      }
      if (distance > algorithm.stationaryTolerance || transition) quietSince = ms;
      for (const [position, target] of [
        [x, anchor.x],
        [y, anchor.y],
      ]) {
        if (target > 0) size = Math.min(size, position / target);
        if (target < 1) size = Math.min(size, (1 - position) / (1 - target));
      }
    } else {
      transition = undefined;
    }
    lost = !locked;
    previousMs = ms;
    return { ms, x, y, locked };
  });
  size = Math.max(1 / maxZoom, size);
  const origin = (position: number, target: number) =>
    Math.max(0, Math.min(1 - size, position - size * target));
  return samples.map((sample) => ({
    ms: sample.ms,
    x: origin(sample.x, anchor.x),
    y: origin(sample.y, anchor.y),
    w: size,
    h: size,
    locked: sample.locked,
  }));
}

/** Median displacement of several scene landmarks rejects an independently moving subject.
 * Remove the slow camera path so a sustained pan survives stabilization. */
export function sceneShake(
  tracks: { point: { x: number; y: number }; frames: Sample[] }[],
  anchor: { x: number; y: number },
): Sample[] {
  const median = (a: number[]) => {
    a.sort((l, r) => l - r);
    return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
  };
  let smoothX = 0,
    smoothY = 0,
    previousMs: number | undefined;
  return (tracks[0]?.frames ?? []).map(([ms], index) => {
    const dx: number[] = [],
      dy: number[] = [];
    let confidenceSum = 0;
    for (const { point, frames } of tracks) {
      const f = frames[index];
      if (f?.[0] === ms && f[4]) {
        confidenceSum += f[3];
        dx.push(f[1] - point.x);
        dy.push(f[2] - point.y);
      }
    }
    if (dx.length < 2) {
      previousMs = undefined;
      return [ms, anchor.x, anchor.y, 0, false];
    }
    const x = median(dx),
      y = median(dy);
    const alpha =
      previousMs === undefined ? 1 : 1 - Math.exp(-(ms - previousMs) / algorithm.sceneSmoothingMs);
    smoothX += alpha * (x - smoothX);
    smoothY += alpha * (y - smoothY);
    previousMs = ms;
    return [
      ms,
      anchor.x + x - smoothX,
      anchor.y + y - smoothY,
      confidenceSum / tracks.length,
      true,
    ];
  });
}
