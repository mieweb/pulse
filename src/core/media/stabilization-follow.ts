import { Buffer } from 'buffer';

import type { StabilizationFrame } from '../../../modules/pulse-overlay-export';
import { followSamples, type FollowSample, type FollowTrack } from './callout-follow';
import { previewPoint } from './stabilization-camera';

export type StabilizationGeometry = { aspect: number; crops: StabilizationFrame[] };

// The native render uses one zoom throughout. Keep just its changes in framing,
// independently of the optional tracking diagnostics. At 36,000 pictures this
// takes at most 672 KB including base64. Preserve exact source PTS and use
// Follow's 1/60000 grid for the origin and the signed angle (at most 0.5 rad).
const STRIDE = 14;
const SCALE = 60_000;
const MAX_BASE64_LENGTH = 4 * Math.ceil((36_000 * STRIDE) / 3);
export function stabilizationGeometry(
  crops: readonly StabilizationFrame[],
  width: number,
  height: number,
) {
  const bytes = new Uint8Array(crops.length * STRIDE);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [i, crop] of crops.entries()) {
    const prev = crops[i - 1];
    if (crop.w !== crops[0].w || Math.abs(crop.angle ?? 0) * SCALE > 32_767)
      throw new Error('This stabilization crop cannot be saved.');
    if (prev && prev.x === crop.x && prev.y === crop.y && prev.angle === crop.angle) continue;
    view.setFloat64(offset, crop.ms, true);
    view.setUint16(offset + 8, Math.round(crop.x * SCALE), true);
    view.setUint16(offset + 10, Math.round(crop.y * SCALE), true);
    view.setInt16(offset + 12, Math.round((crop.angle ?? 0) * SCALE), true);
    offset += STRIDE;
  }
  return {
    cropPath: {
      version: 1,
      aspect: width / height,
      w: crops[0].w,
      frames: Buffer.from(bytes.buffer, 0, offset).toString('base64'),
    },
  };
}

export function readStabilizationGeometry(raw?: string | null): StabilizationGeometry | null {
  if (!raw) return null;
  const path = JSON.parse(raw)?.cropPath;
  if (path === undefined) return null;
  const invalid = () => new Error('Could not read the stabilization crop path.');
  if (!path) throw invalid();
  const { aspect, w, frames } = path;
  if (
    path.version !== 1 ||
    !Number.isFinite(aspect) ||
    aspect <= 0 ||
    !Number.isFinite(1 / aspect) ||
    !Number.isFinite(w) ||
    w <= 0 ||
    w > 1 ||
    !Number.isFinite(1 / w) ||
    typeof frames !== 'string' ||
    !frames.length ||
    frames.length > MAX_BASE64_LENGTH ||
    frames.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(frames)
  )
    throw invalid();
  const bytes = Buffer.from(frames, 'base64');
  if (!bytes.length || bytes.length % STRIDE) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const crops: StabilizationFrame[] = [];
  for (let at = 0; at < bytes.length; at += STRIDE) {
    const ms = view.getFloat64(at, true);
    const x = view.getUint16(at + 8, true) / SCALE;
    const y = view.getUint16(at + 10, true) / SCALE;
    const angle = view.getInt16(at + 12, true) / SCALE;
    if (!Number.isFinite(ms) || x > 1 || y > 1 || ms < 0 || ms <= (crops.at(-1)?.ms ?? -1))
      throw invalid();
    crops.push({ ms, x, y, w, angle });
  }
  return { aspect, crops };
}

/** Keep the stored path in the retained picture's coordinates. The renderer
 * holds each crop through the next PTS, even across identical Follow samples.
 * Apply changes from either stream before projecting through the beat edits. */
export function projectedFollowSamples(
  follow: FollowTrack,
  geometry: StabilizationGeometry | null,
) {
  const samples = followSamples(follow);
  if (!geometry) return samples;
  const { crops, aspect } = geometry;
  const result: FollowSample[] = [];
  let j = 0;
  for (const [i, [ms, x, y, confidence, locked]] of samples.entries()) {
    const until = Math.min(follow.endMs, samples[i + 1]?.[0] ?? Infinity);
    while (crops[j + 1]?.ms <= ms) j++;
    let time = ms;
    for (;;) {
      const p = previewPoint({ x, y }, crops[j], aspect);
      result.push([time, p.x, p.y, confidence, locked]);
      if (!crops[j + 1] || crops[j + 1].ms >= until) break;
      time = crops[++j].ms;
    }
  }
  return result;
}
