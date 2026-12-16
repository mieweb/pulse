import type {
  ReferenceTrackingFrame,
  TrackingFrame,
} from '../../../modules/pulse-callout-detector';
import { stabilizationAlgorithm as config } from './stabilization-provenance';

type Point = { x: number; y: number };
type Pose = Point & { roll: number };
type Crop = Point & { w: number; angle?: number };

// Rotate a displacement in physical pixels and return upright source fractions.
function rotate(x: number, y: number, angle: number, aspect: number): Point {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { x: c * x - (s * y) / aspect, y: s * x * aspect + c * y };
}

export function previewPoint(point: Point, crop: Crop, aspect: number): Point {
  const p = rotate(
    point.x - crop.x - crop.w / 2,
    point.y - crop.y - crop.w / 2,
    -(crop.angle ?? 0),
    aspect,
  );
  return { x: 0.5 + p.x / crop.w, y: 0.5 + p.y / crop.w };
}

/** Map an observation on the rendered picture back to the retained source. */
export function sourcePoint(point: Point, crop: Crop, aspect: number): Point {
  const p = rotate(point.x - 0.5, point.y - 0.5, crop.angle ?? 0, aspect);
  return {
    x: Math.max(0, Math.min(1, crop.x + (0.5 + p.x) * crop.w)),
    y: Math.max(0, Math.min(1, crop.y + (0.5 + p.y) * crop.w)),
  };
}

// Symmetric, time-weighted smoothing preserves slow camera moves and does not
// anticipate a missing sample by counting a burst of short frames more heavily.
function smooth(path: Pose[], times: number[], sigma: number): Pose[] {
  const weights = times.map((t, i) => Math.max(1, ((times[i + 1] ?? t) - (times[i - 1] ?? t)) / 2));
  let left = 0,
    right = 0;
  return times.map((t, i) => {
    while (times[left] < t - 3 * sigma) left++;
    while (right + 1 < times.length && times[right + 1] <= t + 3 * sigma) right++;
    let x = 0,
      y = 0,
      roll = 0,
      total = 0;
    for (let j = left; j <= right; j++) {
      const w = Math.exp(-0.5 * ((times[j] - t) / sigma) ** 2) * weights[j];
      x += w * path[j].x;
      y += w * path[j].y;
      roll += w * path[j].roll;
      total += w;
    }
    return total ? { x: x / total, y: y / total, roll: roll / total } : path[i];
  });
}

function softBound(value: number, lo: number, hi: number): number {
  if (hi <= lo) return (hi + lo) / 2;
  const band = Math.min(config.edgeEaseFraction, (hi - lo) / 4);
  if (value < lo + band) return lo + band * (1 - Math.tanh((lo + band - value) / band));
  if (value > hi - band) return hi - band * (1 - Math.tanh((value - hi + band) / band));
  return value;
}

export function cameraCrops(
  frames: readonly Readonly<TrackingFrame>[],
  sceneTrack: readonly ReferenceTrackingFrame[],
  anchor: Point,
  strength: number,
  aspect: number,
  scene: boolean,
) {
  const times = frames.map((f) => f[0]);
  let x = 0,
    y = 0,
    roll = 0;
  const path = sceneTrack.map((f, i) => {
    const m = f.motion;
    if (m) {
      const prev = frames[Math.max(0, i - 1)];
      // Each transform acts on the previous image. Follow the original frame
      // center through the scene, or measure motion at the last tracked point.
      const px = scene ? x : prev[1] - 0.5,
        py = scene ? y : prev[2] - 0.5;
      const d = rotate(px, py, m.roll, aspect);
      x += m.dx + m.scale * d.x - px;
      y += m.dy + m.scale * d.y - py;
      roll += m.roll;
    }
    return { x, y, roll };
  });
  const slow = smooth(path, times, config.cameraSmoothingMs);
  const shake = path.map((p, i) => ({
    x: p.x - slow[i].x,
    y: p.y - slow[i].y,
    roll: p.roll - slow[i].roll,
  }));
  // Remove shake before interpolating missing target positions. Corrections
  // across a loss continue following measured camera motion on each picture.
  const residual = frames.map((f, i) => ({
    x: f[1] - anchor.x - shake[i].x,
    y: f[2] - anchor.y - shake[i].y,
    roll: 0,
  }));
  let previous = -1;
  for (let i = 0; i <= frames.length; i++) {
    if (i < frames.length && !frames[i][4]) continue;
    for (let j = previous + 1; j < i; j++) {
      const a = residual[Math.max(0, previous < 0 ? i : previous)] ?? { x: 0, y: 0 };
      const b = residual[i] ?? a;
      const t =
        previous >= 0 && i < frames.length
          ? (times[j] - times[previous]) / (times[i] - times[previous])
          : 0;
      const u = t * t * (3 - 2 * t);
      residual[j] = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, roll: 0 };
    }
    previous = i;
  }
  const base = smooth(residual, times, config.motionSmoothingMs);
  const limit = (config.maxZoom - 1) / Math.max(aspect, 1 / aspect);
  let size = 1;
  const geometry = shake.map((p, i) => {
    const angle = limit * Math.tanh((strength * p.roll) / limit);
    const pivot = rotate(anchor.x - 0.5, anchor.y - 0.5, angle, aspect);
    const c = Math.abs(Math.cos(angle)),
      s = Math.abs(Math.sin(angle));
    const ex = (c + s / aspect) / 2,
      ey = (c + s * aspect) / 2;
    // At full point strength, follow the measured detail even during a fast nod.
    // Lower strengths progressively favor the smooth target trajectory.
    const target = (axis: 'x' | 'y') =>
      anchor[axis] +
      strength *
        (p[axis] + (scene ? 0 : base[i][axis] + strength * (residual[i][axis] - base[i][axis])));
    const tx = target('x'),
      ty = target('y');
    for (const [at, near, far] of [
      [tx, ex + pivot.x, ex - pivot.x],
      [ty, ey + pivot.y, ey - pivot.y],
    ]) {
      if (near > 0) size = Math.min(size, at / near);
      if (far > 0) size = Math.min(size, (1 - at) / far);
    }
    return { angle, pivot, ex, ey, tx, ty };
  });
  size = Math.max(1 / (scene ? config.maxZoom : config.pointMaxZoom), size);
  return geometry.map(({ angle, pivot, ex, ey, tx, ty }, i) => {
    // Reserve some travel for fast corrections when the slow target path
    // exceeds the available crop. Ease both into and out of that margin.
    const center = (at: number, pivot: number, extent: number, fast: number) => {
      const lo = size * extent,
        hi = 1 - lo,
        margin = Math.max(0, (hi - lo) * config.shakeReserve);
      if (!scene) return Math.max(lo, Math.min(hi, at - size * pivot));
      return softBound(
        softBound(at - size * pivot - fast, lo + margin, hi - margin) + fast,
        lo,
        hi,
      );
    };
    return {
      ms: times[i],
      x: center(tx, pivot.x, ex, strength * shake[i].x) - size / 2,
      y: center(ty, pivot.y, ey, strength * shake[i].y) - size / 2,
      w: size,
      h: size,
      angle,
      locked: frames[i][4],
    };
  });
}
