import type { Segment, VoiceoverTake } from '@/db/schema';
import { clipRender, narratedStillMs } from '@/utils/segment-window';

import { takeDuration } from './voiceover-timing';

export type VoiceoverPart = Pick<
  VoiceoverTake,
  'startMs' | 'trimStartMs' | 'trimEndMs' | 'playbackRate'
>;
export type PlacedVoiceoverTake = VoiceoverTake & { parts: VoiceoverPart[] };
type TakeAnchor = Pick<
  VoiceoverTake,
  'startMs' | 'recordStartMs' | 'trimStartMs' | 'playbackRate' | 'pictureAnchor'
>;
type PictureLayout = { starts: readonly number[]; totalMs: number };

/** The source interval owned by one beat and its location when the narration was recorded. */
type BeatWindow = {
  lineage: string;
  // A held frame has its own clock after this exact source out-point. A split sibling
  // can play real footage with the same source times as the frozen tail.
  holdAtMs?: number;
  startMs: number;
  inMs: number;
  outMs: number;
  speed: number;
};
type MeasuredLength = {
  lineage: string;
  inMs: number;
  outMs: number;
  speed: number;
  lengthMs: number;
};
type PictureAnchor = {
  version: 1;
  beats: BeatWindow[];
  measured?: MeasuredLength[];
  still?: true;
  endsOnStill?: true;
  videoEnd?: { lineage: string; outMs: number; atMs: number };
};
export const EMPTY_VOICEOVER_ANCHOR = '{"version":1,"beats":[]}';

const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.00001;
const windowKey = (w: Omit<MeasuredLength, 'lengthMs'>) =>
  JSON.stringify([w.lineage, w.inMs, w.outMs, w.speed]);

function beatWindows(
  segments: readonly Segment[],
  layout?: PictureLayout,
  measured?: ReadonlyMap<string, number>,
) {
  const clips = segments.map((s) => ({ s, r: clipRender(s) })).filter(({ r }) => r.outMs > r.inMs);
  const starts = layout?.starts.length === clips.length ? layout.starts : undefined;
  const readings: MeasuredLength[] = [];
  let offset = 0;
  const slotStarts: number[] = [];
  const beats = clips.flatMap(({ s, r }, i): BeatWindow[] => {
    const requested = {
      lineage: s.voiceoverLineage ?? s.id,
      inMs: r.inMs,
      outMs: r.outMs,
      speed: r.speed,
    };
    const estimated = (r.outMs - r.inMs) / r.speed;
    const startMs = starts?.[i] ?? offset;
    slotStarts.push(startMs);
    const holdMs = s.holdEndMs ?? 0;
    const lengthMs = starts
      ? (starts[i + 1] ?? layout!.totalMs) - startMs - holdMs
      : (measured?.get(windowKey(requested)) ?? estimated);
    if (lengthMs > 0 && !sameTime(lengthMs, estimated)) readings.push({ ...requested, lengthMs });
    offset = startMs + lengthMs + holdMs;
    const motion = { ...requested, startMs, outMs: r.inMs + lengthMs * r.speed };
    if (!holdMs) return [motion];
    return [
      motion,
      {
        lineage: requested.lineage,
        holdAtMs: r.outMs,
        startMs: startMs + lengthMs,
        inMs: 0,
        outMs: holdMs,
        speed: 1,
      },
    ];
  });
  return { beats, readings, slotStarts };
}

const beatEnd = (b: BeatWindow) => b.startMs + (b.outMs - b.inMs) / b.speed;
const videoTime = (b: BeatWindow, at: number) => b.inMs + (at - b.startMs) * b.speed;
const draftTime = (b: BeatWindow, source: number) => b.startMs + (source - b.inMs) / b.speed;

export function videoHoldLength(take: VoiceoverPart, atMs: number) {
  return narratedStillMs(Math.max(0, take.startMs + takeDuration(take) - atMs));
}

/** The moving picture keeps its source interval. A second clock owns only the frozen audio. */
export function videoVoiceoverAnchor(
  take: VoiceoverPart,
  segment: Segment,
  picture: readonly Segment[],
  layout?: PictureLayout,
) {
  const { beats, readings } = beatWindows(picture, layout);
  const r = clipRender(segment);
  const lineage = segment.voiceoverLineage ?? segment.id;
  const motion = beats.find(
    (b) => b.holdAtMs === undefined && b.lineage === lineage && b.inMs === r.inMs,
  );
  if (!motion) throw new Error('The video beat is no longer available to extend.');
  const atMs = beatEnd(motion);
  // Keep the full microphone source available if a fitted take returns to its original speed.
  const holdMs = videoHoldLength({ ...take, playbackRate: 1 }, atMs);
  const tail = { lineage, holdAtMs: r.outMs, startMs: atMs, inMs: 0, outMs: holdMs, speed: 1 };
  return JSON.stringify({
    version: 1,
    beats: holdMs ? [motion, tail] : [motion],
    videoEnd: { lineage, outMs: r.outMs, atMs },
    ...(readings.length && { measured: readings }),
  } satisfies PictureAnchor);
}

export function narratedVideoEnd(anchor: string | null) {
  return parseAnchor(anchor)?.videoEnd;
}

/** A take that owns a still's duration stays on that beat, even when recorded over its old end. */
export function stillVoiceoverAnchor(
  segment: Segment,
  startMs: number,
  previous: readonly Segment[],
  layout?: PictureLayout,
  recordStartMs = startMs,
): string {
  // A native start can differ from the estimated prefix, especially after trimming video.
  // The resized beat's old length is obsolete. Keep the measurements for every other beat.
  const lineage = segment.voiceoverLineage ?? segment.id;
  const original = beatWindows(previous, layout);
  const measured = original.readings.filter((r) => r.lineage !== lineage);
  const prefix = original.beats.filter((b) => b.startMs < startMs && beatEnd(b) > recordStartMs);
  return JSON.stringify({
    version: 1,
    ...(prefix.length ? { endsOnStill: true as const } : { still: true as const }),
    ...(measured.length && { measured }),
    beats: [...prefix, { lineage, startMs, inMs: 0, outMs: segment.durationMs, speed: 1 }],
  } satisfies PictureAnchor);
}

function heldBeat(anchor: PictureAnchor | undefined) {
  return anchor?.still || anchor?.endsOnStill ? anchor.beats.at(-1) : undefined;
}

export function narratedStillLineage(value: string | null): string | undefined {
  return heldBeat(parseAnchor(value))?.lineage;
}

/** The recording may begin over video. Only its suffix over the held picture sets its length. */
export function narratedStillStart(value: string | null) {
  return heldBeat(parseAnchor(value))?.startMs;
}

export function captureVoiceoverAnchor(
  take: Pick<VoiceoverTake, 'startMs' | 'recordStartMs' | 'durationMs' | 'trimStartMs'>,
  segments: readonly Segment[],
  layout?: PictureLayout,
): string | null {
  const first = Math.min(take.recordStartMs ?? take.startMs, take.startMs);
  // Include hidden tails and the full 1× source for correction Undo and Restore original speed.
  const last = take.startMs + take.durationMs - take.trimStartMs;
  const { beats: picture, readings } = beatWindows(segments, layout);
  const covered = new Set(
    picture.filter((b) => beatEnd(b) > first && b.startMs < last).map((b) => b.lineage),
  );
  if (!covered.size) return null;
  // Keep all pieces of a covered beat so a later correction can replay its original source clock.
  // Unrelated beats only need a measurement when their native and estimated lengths differed.
  const beats = picture.filter((b) => covered.has(b.lineage));
  return JSON.stringify({
    version: 1,
    beats,
    ...(readings.length > 0 && { measured: readings }),
  } satisfies PictureAnchor);
}

function parseAnchor(value: string | null | undefined): PictureAnchor | undefined {
  if (!value) return undefined;
  try {
    const anchor: PictureAnchor = JSON.parse(value);
    if (anchor?.version !== 1 || !Array.isArray(anchor.beats)) return;
    let lastStart = -1;
    for (const b of anchor.beats) {
      if (
        !b ||
        typeof b.lineage !== 'string' ||
        !b.lineage ||
        ![b.startMs, b.inMs, b.outMs, b.speed].every(Number.isFinite) ||
        b.startMs < 0 ||
        b.startMs < lastStart ||
        b.inMs < 0 ||
        b.outMs <= b.inMs ||
        b.speed <= 0
      )
        return;
      lastStart = b.startMs;
    }
    if (anchor.videoEnd !== undefined) {
      const end = anchor.videoEnd;
      if (
        !end ||
        typeof end.lineage !== 'string' ||
        !Number.isFinite(end.outMs) ||
        end.outMs <= 0 ||
        !Number.isFinite(end.atMs) ||
        end.atMs <= 0 ||
        !anchor.beats.some((b) => b.lineage === end.lineage)
      )
        return;
    }
    if (
      anchor.beats.some(
        (b) =>
          b.holdAtMs !== undefined &&
          (!Number.isFinite(b.holdAtMs) || b.holdAtMs <= 0 || b.speed !== 1),
      )
    )
      return;
    if (anchor.still !== undefined && (anchor.still !== true || anchor.beats.length !== 1)) return;
    if (anchor.endsOnStill !== undefined && (anchor.endsOnStill !== true || !anchor.beats.length))
      return;
    const held = heldBeat(anchor);
    if (held && (held.inMs !== 0 || held.speed !== 1)) return;
    if (
      anchor.measured !== undefined &&
      (!Array.isArray(anchor.measured) ||
        !anchor.measured.every(
          (m) =>
            m &&
            typeof m.lineage === 'string' &&
            m.lineage.length > 0 &&
            [m.inMs, m.outMs, m.speed, m.lengthMs].every(Number.isFinite) &&
            m.inMs >= 0 &&
            m.outMs > m.inMs &&
            m.speed > 0 &&
            m.lengthMs > 0,
        ))
    )
      return;
    return anchor;
  } catch {
    return undefined;
  }
}

export const validVoiceoverAnchor = (value: string): boolean => !!parseAnchor(value);

/** Picture clocks required even when a correction currently hides the microphone source. */
export const anchoredPictureLineages = (value: string | null) =>
  parseAnchor(value)?.beats.map((beat) => beat.lineage) ?? [];

function measuredLengths(anchors: readonly (PictureAnchor | undefined)[]) {
  const measured = new Map<string, number>();
  for (const anchor of anchors) {
    for (const reading of anchor?.measured ?? [])
      measured.set(windowKey(reading), reading.lengthMs);
  }
  return measured;
}

/** Where all current clips sit when their recorded native lengths improve the headless estimate. */
export function recordedPictureLayout(
  takes: readonly VoiceoverTake[],
  segments: readonly Segment[],
): PictureLayout | undefined {
  // Most recordings need no calibration. Skip both JSON decoding and layout reconstruction then.
  const readings = takes.filter((t) => t.pictureAnchor?.includes('"measured"'));
  if (!readings.length) return;
  const measured = measuredLengths(readings.map((t) => parseAnchor(t.pictureAnchor)));
  if (!measured.size) return;
  const picture = beatWindows(segments, undefined, measured);
  if (!picture.readings.length) return;
  return {
    starts: picture.slotStarts,
    totalMs: beatEnd(picture.beats[picture.beats.length - 1]),
  };
}

export function voiceoverParts(
  take: VoiceoverPart & { parts?: VoiceoverPart[] },
): readonly VoiceoverPart[] {
  return take.parts ?? [take];
}

function appendPart(parts: VoiceoverPart[], part: VoiceoverPart) {
  if (part.trimEndMs <= part.trimStartMs) return;
  const previous = parts.at(-1);
  // A simple picture split has no audible seam. Keep one continuous bar and native audio insert.
  if (
    previous &&
    previous.playbackRate === part.playbackRate &&
    sameTime(previous.trimEndMs, part.trimStartMs) &&
    sameTime(previous.startMs + takeDuration(previous), part.startMs)
  ) {
    previous.trimEndMs = part.trimEndMs;
  } else parts.push(part);
}

const sourceClock = (beat: BeatWindow) => JSON.stringify([beat.lineage, beat.holdAtMs]);

function byLineage(beats: readonly BeatWindow[]) {
  const picture = new Map<string, BeatWindow[]>();
  for (const beat of beats) {
    const key = sourceClock(beat);
    const lineage = picture.get(key);
    if (lineage) lineage.push(beat);
    else picture.set(key, [beat]);
  }
  for (const lineage of picture.values()) lineage.sort((a, b) => a.inMs - b.inMs);
  return picture;
}

function placedParts(
  take: VoiceoverPart,
  beats: readonly BeatWindow[],
  picture: ReadonlyMap<string, BeatWindow[]>,
): VoiceoverPart[] {
  const pieces: VoiceoverPart[] = [];
  const rate = take.playbackRate ?? 1;
  for (const old of beats) {
    let videoMs = Math.max(old.inMs, videoTime(old, take.startMs));
    const audioAt = (source: number) =>
      take.trimStartMs + (draftTime(old, source) - take.startMs) * rate;
    let audioMs = Math.max(take.trimStartMs, audioAt(videoMs));
    const audioEnd = Math.min(take.trimEndMs, audioAt(old.outMs));
    // Advance the speech clock in source order, including the interval removed by a cut.
    // Each remaining slice hears the same samples as before splitting, at the take's own rate.
    for (const live of picture.get(sourceClock(old)) ?? []) {
      const begin = Math.max(live.inMs, videoMs);
      const end = Math.min(live.outMs, old.outMs);
      if (end <= begin) continue;
      const trimStartMs = audioMs + ((begin - videoMs) / live.speed) * rate;
      audioMs = trimStartMs + ((end - begin) / live.speed) * rate;
      videoMs = end;
      const trimEndMs = Math.min(audioEnd, audioMs);
      if (trimEndMs > trimStartMs)
        pieces.push({
          startMs: draftTime(live, begin),
          trimStartMs,
          trimEndMs,
          playbackRate: rate,
        });
    }
  }
  pieces.sort((a, b) => a.startMs - b.startMs);
  const parts: VoiceoverPart[] = [];
  for (const piece of pieces) appendPart(parts, piece);
  return parts;
}

/** Retain the recording's identity and source-clock fields; only its surviving audio windows
 * are placed on the current picture. Hidden recordings remain in storage for picture Undo. */
export function placeVoiceoverTakes(
  takes: readonly VoiceoverTake[],
  segments: readonly Segment[],
  layout?: PictureLayout,
): PlacedVoiceoverTake[] {
  if (!takes.length) return [];
  const recordings = takes.map((take) => ({ take, anchor: parseAnchor(take.pictureAnchor) }));
  const measured = layout ? undefined : measuredLengths(recordings.map((r) => r.anchor));
  const picture = byLineage(beatWindows(segments, layout, measured).beats);
  // Punching in over video can correct one take at the playhead and reach a still with its
  // own earlier narration. Only the newest take speaks for that still; keep both video prefixes.
  const owners = new Map<string, number>();
  for (const { take, anchor } of recordings) {
    const held = heldBeat(anchor);
    if (
      held &&
      take.trimEndMs > take.trimStartMs &&
      take.startMs + takeDuration(take) > held.startMs
    )
      owners.set(held.lineage, Math.max(owners.get(held.lineage) ?? 0, take.sequence));
  }
  const result: PlacedVoiceoverTake[] = [];
  for (const { take, anchor } of recordings) {
    if (take.trimEndMs <= take.trimStartMs) continue;
    const held = heldBeat(anchor);
    const beats =
      held && (owners.get(held.lineage) ?? 0) > take.sequence
        ? anchor?.beats.slice(0, -1)
        : anchor?.beats;
    const parts = beats ? placedParts(take, beats, picture) : [...voiceoverParts(take)];
    if (parts.length) result.push({ ...take, parts });
  }
  return result;
}

/** When a correction is removed from the middle of a chain, replay the later child's
 * press in the predecessor's original clock, even if picture was cut between recordings. */
export function correctionSourceCut(parent: TakeAnchor, child: TakeAnchor): number | null {
  const at = child.recordStartMs ?? child.startMs;
  const parentAnchor = parseAnchor(parent.pictureAnchor);
  const childAnchor = parseAnchor(child.pictureAnchor);
  if (parentAnchor?.beats.length === 0 || childAnchor?.beats.length === 0) return null;
  if (parentAnchor && childAnchor) {
    const parts = placedParts(
      { ...parent, trimEndMs: Infinity },
      parentAnchor.beats,
      byLineage(childAnchor.beats),
    );
    const playing = parts.find((p) => p.startMs <= at && at < p.startMs + takeDuration(p));
    if (playing) return playing.trimStartMs + (at - playing.startMs) * playing.playbackRate;
    // A press at the same frame can precede the first retained microphone sample.
    const press = parent.recordStartMs;
    if (press != null && press < parent.startMs) {
      const old = parentAnchor.beats.find((b) => b.startMs <= press && press < beatEnd(b));
      const live = childAnchor.beats.find((b) => b.startMs <= at && at < beatEnd(b));
      if (
        old &&
        live &&
        sourceClock(old) === sourceClock(live) &&
        sameTime(videoTime(old, press), videoTime(live, at))
      )
        return parent.trimStartMs;
    }
    return null;
  }
  if (
    parent.recordStartMs != null &&
    at < parent.startMs &&
    Math.abs(at - parent.recordStartMs) < 0.00001
  )
    return parent.trimStartMs;
  return parent.trimStartMs + (at - parent.startMs) * parent.playbackRate;
}
