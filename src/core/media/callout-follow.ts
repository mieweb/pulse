import { Buffer } from 'buffer';

/** Source presentation time in milliseconds, upright source fractions, confidence and lock.
 * Each sample applies until the next one, including through variable-frame-rate holds. */
export type FollowSample = [ms: number, x: number, y: number, confidence: number, locked: boolean];

export type FollowTrack = Readonly<{
  startMs: number;
  endMs: number;
  referenceMs: number;
  referenceX: number;
  referenceY: number;
  video: Readonly<{ width: number; height: number; rotation: number }>;
  /** Base64 records: source PTS (float64), x/y (uint16 / 60000), confidence (uint16 / 1000).
   * All fields are little-endian. Bit 15 of confidence marks a lost frame. */
  samples: string;
}>;

const RECORD_BYTES = 14;
const COORDINATE_SCALE = 60_000;
const LOST = 0x8000;
// The native decoder bounds a request at this many frames. At most 672 KB per stored path,
// including base64, so both sides of an edit fit inside the 2 MiB Undo budget.
const MAX_RECORDS = 36_000;
const MAX_BASE64_LENGTH = 4 * Math.ceil((RECORD_BYTES * MAX_RECORDS) / 3);
const decoded = new WeakMap<FollowTrack, readonly FollowSample[]>();

const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const unit = (v: unknown): v is number => time(v) && v <= 1;

function validSample(row: unknown): row is FollowSample {
  return (
    Array.isArray(row) &&
    row.length === 5 &&
    time(row[0]) &&
    unit(row[1]) &&
    unit(row[2]) &&
    unit(row[3]) &&
    typeof row[4] === 'boolean'
  );
}

function pack(samples: readonly FollowSample[]): string {
  const bytes = new Uint8Array(RECORD_BYTES * samples.length);
  const view = new DataView(bytes.buffer);
  samples.forEach(([ms, x, y, confidence, locked], i) => {
    const at = i * RECORD_BYTES;
    view.setFloat64(at, ms, true);
    view.setUint16(at + 8, Math.round(x * COORDINATE_SCALE), true);
    view.setUint16(at + 10, Math.round(y * COORDINATE_SCALE), true);
    view.setUint16(at + 12, Math.round(confidence * 1000) | (locked ? 0 : LOST), true);
  });
  return Buffer.from(bytes.buffer).toString('base64');
}

export function followSamples(f: FollowTrack): readonly FollowSample[] {
  const cached = decoded.get(f);
  if (cached) return cached;
  if (typeof f.samples !== 'string' || !f.samples.length || f.samples.length > MAX_BASE64_LENGTH)
    throw new Error('Invalid spotlight data.');
  if (f.samples.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(f.samples))
    throw new Error('Invalid spotlight data.');
  const bytes = Buffer.from(f.samples, 'base64');
  if (!bytes.length || bytes.length % RECORD_BYTES) throw new Error('Invalid spotlight data.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples: FollowSample[] = [];
  let previousMs = -1;
  for (let at = 0; at < bytes.length; at += RECORD_BYTES) {
    const ms = view.getFloat64(at, true);
    const x = view.getUint16(at + 8, true) / COORDINATE_SCALE;
    const y = view.getUint16(at + 10, true) / COORDINATE_SCALE;
    const state = view.getUint16(at + 12, true);
    const confidence = (state & ~LOST) / 1000;
    if (!time(ms) || ms <= previousMs || x > 1 || y > 1 || confidence > 1)
      throw new Error('Invalid spotlight sample.');
    const locked = (state & LOST) === 0;
    const previous = samples[samples.length - 1];
    if (!locked && previous && (x !== previous[1] || y !== previous[2]))
      throw new Error('A lost spotlight must hold its last position.');
    samples.push([ms, x, y, confidence, locked]);
    previousMs = ms;
  }
  decoded.set(f, samples);
  return samples;
}

/** Exclusive end of the last locked picture in [startMs, endMs), on the source PTS clock.
 * A held picture can begin before the in-point. No lock in this window yields startMs. */
export function followLockEndMs(follow: FollowTrack, startMs: number, endMs: number): number {
  const start = Math.max(startMs, follow.startMs);
  const end = Math.min(endMs, follow.endMs);
  if (end <= start) return startMs;
  const samples = followSamples(follow);
  let lossMs = end;
  for (let i = samples.length - 1; i >= 0; i--) {
    const [ms, , , , locked] = samples[i];
    if (ms >= end) continue;
    if (locked) return lossMs;
    if (ms <= start) break;
    lossMs = ms;
  }
  return startMs;
}

export function validFollowTrack(value: unknown): value is FollowTrack {
  if (!value || typeof value !== 'object') return false;
  const f = value as FollowTrack;
  if (!(
    time(f.startMs) &&
    time(f.endMs) &&
    f.endMs > f.startMs &&
    time(f.referenceMs) &&
    unit(f.referenceX) &&
    unit(f.referenceY) &&
    f.video &&
    Number.isSafeInteger(f.video.width) &&
    f.video.width > 0 &&
    Number.isSafeInteger(f.video.height) &&
    f.video.height > 0 &&
    Number.isSafeInteger(f.video.rotation) &&
    f.video.rotation % 90 === 0
  ))
    return false;
  try {
    followSamples(f);
    return true;
  } catch {
    return false;
  }
}

/** Store changes in displayed values. At 4K the coordinate rounding error is under 0.04px. */
export function makeFollowTrack(
  meta: Omit<FollowTrack, 'samples'>,
  frames: readonly FollowSample[],
): FollowTrack {
  if (!frames.length || frames.length > MAX_RECORDS)
    throw new Error('Choose a shorter spotlight with decodable frames.');
  const samples: FollowSample[] = [];
  let x = meta.referenceX,
    y = meta.referenceY;
  let previousMs = -1;
  for (const row of frames) {
    if (!validSample(row) || row[0] <= previousMs)
      throw new Error('Invalid tracking timestamps or coordinates.');
    const [ms, nextX, nextY, score, locked] = row;
    previousMs = ms;
    if (locked) {
      x = nextX;
      y = nextY;
    }
    const qx = Math.round(x * COORDINATE_SCALE) / COORDINATE_SCALE;
    const qy = Math.round(y * COORDINATE_SCALE) / COORDINATE_SCALE;
    const confidence = Math.round(score * 1000) / 1000;
    const last = samples[samples.length - 1];
    if (!last || last[1] !== qx || last[2] !== qy || last[3] !== confidence || last[4] !== locked)
      samples.push([ms, qx, qy, confidence, locked]);
  }
  const result = { ...meta, samples: pack(samples) };
  decoded.set(result, samples);
  if (!validFollowTrack(result)) throw new Error('Invalid spotlight reference frame.');
  return result;
}

/** Keep the picture and confidence at the cut. An ongoing loss also needs its original PTS
 * so a second cut, or a reopened copy, preserves how long that picture has already been lost. */
export function sliceFollowTrack(f: FollowTrack, start: number, end: number): FollowTrack {
  const startMs = Math.max(f.startMs, start);
  const endMs = Math.min(f.endMs, end);
  if (endMs <= startMs || (startMs === f.startMs && endMs === f.endMs)) return f;
  const source = followSamples(f);
  const firstAfter = source.findIndex(([ms]) => ms > startMs);
  const from = firstAfter < 0 ? source.length - 1 : Math.max(0, firstAfter - 1);
  const samples = source.slice(from).filter(([ms]) => ms < endMs);
  if (!samples.length) return f;
  if (!samples[0][4]) {
    let onset = from;
    while (onset > 0 && !source[onset - 1][4]) onset--;
    if (onset < from) samples.unshift(source[onset]);
  }
  const result = { ...f, startMs, endMs, samples: pack(samples) };
  decoded.set(result, samples);
  return result;
}

export function sameFollowTrack(a: FollowTrack | undefined, b: FollowTrack | undefined) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.startMs === b.startMs &&
      a.endMs === b.endMs &&
      a.referenceMs === b.referenceMs &&
      a.referenceX === b.referenceX &&
      a.referenceY === b.referenceY &&
      a.video.width === b.video.width &&
      a.video.height === b.video.height &&
      a.video.rotation === b.video.rotation &&
      a.samples === b.samples)
  );
}
