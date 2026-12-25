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
type SourceWindow = BeatWindow & { authoredSpeed?: number };
type MeasuredLength = {
  lineage: string;
  inMs: number;
  outMs: number;
  speed: number;
  lengthMs: number;
};
type PictureRateChange = { atMs: number; rate: number };
// An edited copy retains the picture-speed ratios independently of the authored Fit setting.
type PictureRates = { pictureRate?: number; pictureRateChanges?: readonly PictureRateChange[] };
type PictureAnchor = PictureRates & {
  version: 1 | 2;
  beats: BeatWindow[];
  measured?: MeasuredLength[];
  still?: true;
  endsOnStill?: true;
  videoEnd?: { lineage: string; outMs: number; atMs: number };
};
export const EMPTY_VOICEOVER_ANCHOR = '{"version":1,"beats":[]}';

const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.00001;
const windowKey = (w: Omit<MeasuredLength, 'lengthMs'>, speed: number | null = w.speed) =>
  JSON.stringify([w.lineage, w.inMs, w.outMs, speed]);
// The pitch-preserving native renderers support these effective sample-to-timeline ratios.
const MIN_RENDER_RATE = 1 / 32;
const MAX_RENDER_RATE = 32;
const validPictureRate = (rate: number) =>
  Number.isFinite(rate) && rate >= MIN_RENDER_RATE && rate <= MAX_RENDER_RATE;

function validRateChanges(changes: readonly PictureRateChange[]) {
  return (
    Array.isArray(changes) &&
    changes.every(
      (c, i) =>
        c &&
        Number.isFinite(c.atMs) &&
        c.atMs > (changes[i - 1]?.atMs ?? 0) &&
        validPictureRate(c.rate),
    )
  );
}

/** Change of coordinates between the copied picture and the original, pre-Fit microphone clock. */
function pictureClock({ pictureRate = 1, pictureRateChanges }: PictureRates) {
  const sections = [{ atMs: 0, clockMs: 0, rate: pictureRate }];
  for (const change of pictureRateChanges ?? []) {
    const prev = sections[sections.length - 1];
    sections.push({ ...change, clockMs: prev.clockMs + (change.atMs - prev.atMs) * prev.rate });
  }
  return sections;
}

type ClockSections = ReturnType<typeof pictureClock>;

function clockTime(sections: ClockSections, ms: number, from: 'atMs' | 'clockMs') {
  let lo = 0;
  let hi = sections.length;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sections[mid][from] <= ms) lo = mid;
    else hi = mid;
  }
  const section = sections[lo];
  return from === 'atMs'
    ? section.clockMs + (ms - section.atMs) * section.rate
    : section.atMs + (ms - section.clockMs) / section.rate;
}

function pictureEnd(startMs: number, elapsedMs: number, rates: PictureRates) {
  if (!rates.pictureRateChanges?.length) return startMs + elapsedMs / (rates.pictureRate ?? 1);
  const clock = pictureClock(rates);
  return clockTime(clock, clockTime(clock, startMs, 'atMs') + elapsedMs, 'clockMs');
}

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
    // After a speed edit an earlier reading of the same source range still locates its
    // last frame. The native engines round the new slot down to whole timeline milliseconds.
    const measuredSourceMs = measured?.get(windowKey(requested, null));
    const lengthMs = starts
      ? (starts[i + 1] ?? layout!.totalMs) - startMs - holdMs
      : (measured?.get(windowKey(requested)) ??
        (measuredSourceMs === undefined
          ? estimated
          : Math.floor(measuredSourceMs / r.speed + 1e-6)));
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

export function narratedVideoEnd(value: string | null) {
  const anchor = parseAnchor(value);
  const end = anchor?.videoEnd;
  if (!end) return;
  const tail = anchor.beats.find((b) => b.lineage === end.lineage && b.holdAtMs === end.outMs);
  return { ...end, maxHoldMs: tail?.outMs ?? 0, pictureRate: anchor.pictureRate ?? 1 };
}

export type AnchoredVoiceoverPart = VoiceoverPart & { pictureAnchor: string | null };

/** Keep the frame through the last retained microphone sample spoken on its frozen clock.
 * Across-beats takes can use several such clocks. Their capture anchors also include windows
 * where the microphone was silent, which contribute no duration to the picture. */
export function narrationHoldFrames(take: AnchoredVoiceoverPart) {
  const anchor = parseAnchor(take.pictureAnchor);
  const frames: { lineage: string; outMs: number; holdMs: number; owner: boolean }[] = [];
  if (!anchor) return frames;
  const owner = anchor.videoEnd;
  // A shorter Extend take still owns its cut, so removing its last sample can clear a hold.
  if (owner) frames.push({ lineage: owner.lineage, outMs: owner.outMs, holdMs: 0, owner: true });
  const endMs = pictureEnd(take.startMs, takeDuration(take), anchor);
  for (const beat of anchor.beats) {
    if (beat.holdAtMs === undefined) continue;
    const end = Math.min(endMs, beatEnd(beat));
    if (end <= Math.max(take.startMs, beat.startMs)) continue;
    const holdMs = Math.min(beat.outMs, narratedStillMs(videoTime(beat, end)));
    if (owner?.lineage === beat.lineage && owner.outMs === beat.holdAtMs)
      frames[0].holdMs = Math.max(frames[0].holdMs, holdMs);
    else frames.push({ lineage: beat.lineage, outMs: beat.holdAtMs, holdMs, owner: false });
  }
  return frames;
}

/** Redo depends only on cuts to frozen frames the removed take would use again.
 * Capture those windows from each surviving anchor without retaining unrelated picture history. */
export function redoHoldWindows(take: AnchoredVoiceoverPart) {
  const touched = new Set(
    narrationHoldFrames(take)
      .filter((frame) => frame.holdMs > 0)
      .map((frame) => JSON.stringify([frame.lineage, frame.outMs])),
  );
  return (value: string | null) => {
    if (!touched.size) return '';
    const windows = parseAnchor(value)
      ?.beats.filter((beat) => beat.holdAtMs !== undefined && touched.has(sourceClock(beat)))
      .map((beat) => [beat.lineage, beat.holdAtMs, beat.startMs, beat.inMs, beat.outMs]);
    return windows?.length ? JSON.stringify(windows) : '';
  };
}

/** Only the affected frozen window is needed to reverse a picture cut on a long recording. */
export type VoiceoverHoldCut = {
  lineage: string;
  holdAtMs: number;
  startMs: number;
  inMs: number;
  fromMs: number;
  toMs: number;
};

export function voiceoverHoldCuts(
  value: string,
  limits: ReadonlyMap<string, { outMs: number; holdMs: number }[]>,
): VoiceoverHoldCut[] {
  if (!limits.size) return [];
  const anchor = parseAnchor(value);
  return (
    anchor?.beats.flatMap((b) => {
      if (b.holdAtMs === undefined) return [];
      const limit = limits.get(b.lineage)?.find((end) => end.outMs === b.holdAtMs);
      return !limit || b.outMs <= limit.holdMs
        ? []
        : [
            {
              lineage: b.lineage,
              holdAtMs: b.holdAtMs,
              startMs: b.startMs,
              inMs: b.inMs,
              fromMs: b.outMs,
              toMs: limit.holdMs,
            },
          ];
    }) ?? []
  );
}

/** Redo shortens or removes exactly the recorded window. Undo verifies the retained end before restoring it. */
export function replayVoiceoverHoldCuts(
  value: string | null,
  cuts: readonly VoiceoverHoldCut[],
  undo: boolean,
): string {
  const anchor = parseAnchor(value);
  if (!anchor)
    throw new Error('Narration placement changed. The picture edit could not be applied.');
  const beats = [...anchor.beats];
  for (const { lineage, holdAtMs, startMs, inMs, fromMs, toMs } of cuts) {
    const at = beats.findIndex(
      (b) =>
        b.lineage === lineage &&
        b.holdAtMs === holdAtMs &&
        b.startMs === startMs &&
        b.inMs === inMs,
    );
    const expected = undo ? toMs : fromMs;
    const outMs = undo ? fromMs : toMs;
    if (beats[at]?.outMs !== (expected > inMs ? expected : undefined))
      throw new Error('Narration placement changed. The picture edit could not be applied.');
    if (at < 0) beats.push({ lineage, holdAtMs, startMs, inMs, outMs, speed: 1 });
    else if (outMs <= inMs) beats.splice(at, 1);
    else beats[at] = { ...beats[at], outMs };
  }
  return JSON.stringify({ ...anchor, beats: beats.sort((a, b) => a.startMs - b.startMs) });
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
  rates: number | PictureRates = 1,
  heldVideoId?: string,
): string | null {
  const { pictureRate = 1, pictureRateChanges } =
    typeof rates === 'number' ? { pictureRate: rates } : rates;
  if (
    !validPictureRate(pictureRate) ||
    (pictureRateChanges && !validRateChanges(pictureRateChanges))
  )
    return null;
  const first = Math.min(take.recordStartMs ?? take.startMs, take.startMs);
  // Include hidden tails and the full 1× source for correction Undo and Restore original speed.
  const last = pictureEnd(take.startMs, take.durationMs - take.trimStartMs, {
    pictureRate,
    pictureRateChanges,
  });
  const { beats: picture, readings } = beatWindows(segments, layout);
  const covered = new Set(
    picture.filter((b) => beatEnd(b) > first && b.startMs < last).map((b) => b.lineage),
  );
  if (!covered.size) return null;
  // Keep all pieces of a covered beat so a later correction can replay its original source clock.
  // Unrelated beats only need a measurement when their native and estimated lengths differed.
  const beats = picture.filter((b) => covered.has(b.lineage));
  const tail = beats.find((b) => b.lineage === heldVideoId && b.holdAtMs !== undefined);
  return JSON.stringify({
    version: pictureRateChanges?.length ? 2 : 1,
    beats,
    ...(tail?.holdAtMs !== undefined && {
      videoEnd: { lineage: tail.lineage, outMs: tail.holdAtMs, atMs: tail.startMs },
    }),
    ...(pictureRate !== 1 && { pictureRate }),
    ...(pictureRateChanges?.length && { pictureRateChanges }),
    ...(readings.length > 0 && { measured: readings }),
  } satisfies PictureAnchor);
}

function parseAnchor(value: string | null | undefined): PictureAnchor | undefined {
  if (!value) return undefined;
  try {
    const anchor: PictureAnchor = JSON.parse(value);
    if ((anchor?.version !== 1 && anchor?.version !== 2) || !Array.isArray(anchor.beats)) return;
    // Authored and edited picture speeds both fall within 0.25×–4×. Native slots
    // round down to positive whole ms, which can change the shortest slot ratios by <2×.
    if (anchor.pictureRate !== undefined && !validPictureRate(anchor.pictureRate)) return;
    if (anchor.version === 2) {
      if (!anchor.pictureRateChanges?.length || !validRateChanges(anchor.pictureRateChanges))
        return;
    } else if (anchor.pictureRateChanges !== undefined) return;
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
    for (const reading of anchor?.measured ?? []) {
      measured.set(windowKey(reading), reading.lengthMs);
      const range = windowKey(reading, null);
      measured.set(range, Math.max(measured.get(range) ?? 0, reading.lengthMs * reading.speed));
    }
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

/** Filter after placement so muting a take never shifts the picture or reveals an older take. */
export function audibleVoiceoverParts(take: VoiceoverTake): readonly VoiceoverPart[] {
  return take.muted ? [] : voiceoverParts(take);
}

export function continuousVoiceoverParts(left: VoiceoverPart, right: VoiceoverPart) {
  return (
    sameTime(left.trimEndMs, right.trimStartMs) &&
    sameTime(left.startMs + takeDuration(left), right.startMs)
  );
}

function appendPart(parts: VoiceoverPart[], part: VoiceoverPart) {
  if (part.trimEndMs <= part.trimStartMs) return;
  const previous = parts.at(-1);
  // A simple picture split has no audible seam. Keep one continuous bar and native audio insert.
  if (
    previous &&
    previous.playbackRate === part.playbackRate &&
    continuousVoiceoverParts(previous, part)
  ) {
    previous.trimEndMs = part.trimEndMs;
  } else parts.push(part);
}

const sourceClock = (beat: BeatWindow) => JSON.stringify([beat.lineage, beat.holdAtMs]);

/** A measured v1 window stores its duration as a source end at the requested speed. Use
 * its authored endpoints as the common coordinates so a rounded slot still plays all the
 * samples belonging to it. A later trim cuts just its intersection with those coordinates. */
function sourceWindows(
  beats: readonly BeatWindow[],
  readings?: readonly MeasuredLength[],
): readonly SourceWindow[] {
  if (!readings?.length) return beats;
  const measured = new Map(
    readings.map((r) => [windowKey({ ...r, outMs: r.inMs + r.lengthMs * r.speed }), r]),
  );
  return beats.map((b) => {
    const r = b.holdAtMs === undefined && measured.get(windowKey(b));
    return r
      ? { ...b, outMs: r.outMs, speed: (r.outMs - r.inMs) / r.lengthMs, authoredSpeed: b.speed }
      : b;
  });
}

function byLineage(beats: readonly SourceWindow[]) {
  const picture = new Map<string, SourceWindow[]>();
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
  beats: readonly SourceWindow[],
  picture: ReadonlyMap<string, SourceWindow[]>,
  pictureRate = 1,
): VoiceoverPart[] {
  const pieces: VoiceoverPart[] = [];
  const rate = (take.playbackRate ?? 1) * pictureRate;
  for (const old of beats) {
    let videoMs = Math.max(old.inMs, videoTime(old, take.startMs));
    const audioAt = (source: number) =>
      take.trimStartMs + (draftTime(old, source) - take.startMs) * rate;
    // The recording-time picture identifies the microphone samples. Today's picture
    // determines their placement and how quickly they play through the same source frames.
    for (const live of picture.get(sourceClock(old)) ?? []) {
      const begin = Math.max(live.inMs, videoMs);
      const end = Math.min(live.outMs, old.outMs);
      if (end <= begin) continue;
      videoMs = end;
      const trimStartMs = Math.max(take.trimStartMs, audioAt(begin));
      const trimEndMs = Math.min(take.trimEndMs, audioAt(end));
      if (trimEndMs > trimStartMs) {
        const measured = rate * (live.speed / old.speed);
        // Rounding a very short slot (e.g. 1.9 ms to 1 ms) can exceed the renderer's
        // pitch range. Keep all mic samples at the authored ratio across that sub-frame seam.
        const playbackRate = validPictureRate(measured)
          ? measured
          : Math.min(
              MAX_RENDER_RATE,
              Math.max(
                MIN_RENDER_RATE,
                (rate * (live.authoredSpeed ?? live.speed)) / (old.authoredSpeed ?? old.speed),
              ),
            );
        pieces.push({
          startMs: draftTime(live, begin),
          trimStartMs,
          trimEndMs,
          playbackRate,
        });
      }
    }
  }
  pieces.sort((a, b) => a.startMs - b.startMs);
  const parts: VoiceoverPart[] = [];
  for (const piece of pieces) appendPart(parts, piece);
  return parts;
}

/** Replay every copied rate section on one microphone clock. Split a picture window if a
 * former speed boundary now falls inside it (for example, after undoing a picture split). */
function anchoredParts(
  take: VoiceoverPart,
  anchor: PictureAnchor,
  beats: readonly SourceWindow[],
  picture: ReadonlyMap<string, SourceWindow[]>,
) {
  if (!anchor.pictureRateChanges?.length)
    return placedParts(take, beats, picture, anchor.pictureRate);
  const clock = pictureClock(anchor);
  const recorded: SourceWindow[] = [];
  let i = 0;
  for (const beat of beats) {
    const end = beatEnd(beat);
    let start = beat.startMs;
    while (start < end) {
      while (clock[i + 1] && clock[i + 1].atMs <= start) i++;
      const section = clock[i];
      const stop = Math.min(end, clock[i + 1]?.atMs ?? end);
      recorded.push({
        ...beat,
        inMs: videoTime(beat, start),
        outMs: stop === end ? beat.outMs : videoTime(beat, stop),
        startMs: section.clockMs + (start - section.atMs) * section.rate,
        speed: beat.speed / section.rate,
        authoredSpeed: (beat.authoredSpeed ?? beat.speed) / section.rate,
      });
      start = stop;
    }
  }
  return placedParts(
    { ...take, startMs: clockTime(clock, take.startMs, 'atMs') },
    recorded,
    picture,
  );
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
  const live = beatWindows(segments, layout, measured);
  const picture = byLineage(sourceWindows(live.beats, live.readings));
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
    const parts =
      anchor && beats
        ? anchoredParts(take, anchor, sourceWindows(beats, anchor.measured), picture)
        : [...voiceoverParts(take)];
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
    const parentBeats = sourceWindows(parentAnchor.beats, parentAnchor.measured);
    const childBeats = sourceWindows(childAnchor.beats, childAnchor.measured);
    const parts = anchoredParts(
      { ...parent, trimEndMs: Infinity },
      parentAnchor,
      parentBeats,
      byLineage(childBeats),
    );
    const playing = parts.find((p) => p.startMs <= at && at < p.startMs + takeDuration(p));
    if (playing) return playing.trimStartMs + (at - playing.startMs) * playing.playbackRate;
    // A press at the same frame can precede the first retained microphone sample.
    const press = parent.recordStartMs;
    if (press != null && press < parent.startMs) {
      const old = parentBeats.find((b) => b.startMs <= press && press < beatEnd(b));
      const live = childBeats.find((b) => b.startMs <= at && at < beatEnd(b));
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
  if (parentAnchor?.pictureRateChanges?.length) {
    const clock = pictureClock(parentAnchor);
    return (
      parent.trimStartMs +
      (clockTime(clock, at, 'atMs') - clockTime(clock, parent.startMs, 'atMs')) *
        parent.playbackRate
    );
  }
  return (
    parent.trimStartMs +
    (at - parent.startMs) * parent.playbackRate * (parentAnchor?.pictureRate ?? 1)
  );
}
