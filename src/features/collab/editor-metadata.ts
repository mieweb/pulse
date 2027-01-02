// Validate the initial editor settings and merged revisions before letting peer data name
// files or become legacy rows. In particular, no settings, file paths or undo snapshots
// are permitted inside a caption, overlay, stabilization recipe or narration anchor.
import * as z from 'zod/v4-mini';
import { TUTOR_FORMAT_IDS } from '../../core/tutor-format';
import { validTitleCard } from '../../core/title-card';
import { validCallout } from '../../core/media/callout';
import { readStabilizationGeometry } from '../../core/media/stabilization-follow';
import { MAX_VOICEOVER_RATE } from '../../core/media/voiceover-timing';
import type { Manifest } from './replica';
import type { TimelineChange } from './timeline-change';

export const validAssetId = (id: string) =>
  typeof id === 'string' && /^[0-9a-f]{64}\.[a-z0-9]{1,10}$/.test(id);

const asset = z.string().check(z.refine(validAssetId));
const number = z.number();
const time = number.check(z.nonnegative());
const positive = number.check(z.positive());
const count = z.int().check(z.nonnegative());
const unit = time.check(z.lte(1));
const text = z.string();
const flag = z.boolean();
const point = { x: unit, y: unit };
const crop = z
  .strictObject({ ...point, w: positive, h: positive })
  .check(z.refine((c) => c.x + c.w <= 1.001 && c.y + c.h <= 1.001));
const interval = { startMs: time, endMs: positive };
const transforms = { speed: number.check(z.gte(0.25), z.lte(4)), flipped: flag, muted: flag };
const edit = z.strictObject({
  ...transforms,
  rotation: count.check(z.lte(3)),
  crop: z.nullable(crop),
  baseWindow: z.optional(
    z.strictObject({ ...interval, holdEndMs: z.optional(count), holdAtMs: z.optional(positive) }),
  ),
});
const cue = { text, t0: time, t1: time };
export const words = z.array(
  z.strictObject({ ...cue, start: z.optional(flag) }).check(z.refine((w) => w.t1 >= w.t0)),
);
const lines = z.array(z.strictObject({ ...cue, words: z.optional(words) }));
const transcript = {
  model: text,
  createdAt: time,
  status: z.enum(['done', 'error']),
  words: z.nullable(words),
};
export const spot = z
  .strictObject({
    id: text,
    type: z.enum(['arrow', 'circle', 'rectangle', 'text']),
    text: z.optional(text),
    sourceLineage: z.optional(text),
    ...point,
    ...interval,
    frameMs: z.optional(positive),
    endMode: z.optional(z.enum(['automatic', 'manual'])),
    keepLoss: z.optional(flag),
    holdAtMs: z.optional(positive),
    follow: z.optional(
      z.strictObject({
        ...interval,
        referenceMs: time,
        referenceX: unit,
        referenceY: unit,
        samples: text,
        video: z.strictObject({ width: positive, height: positive, rotation: number }),
      }),
    ),
  })
  .check(z.refine(validCallout));

const frameCounts = { sampledFrames: count, lockedFrames: count };
const algorithm = z.strictObject({
  name: text,
  version: z.int(),
  cameraSmoothingMs: z.optional(number),
  edgeEaseFraction: z.optional(number),
  shakeReserve: z.optional(number),
  motionSmoothingMs: z.optional(number),
  maxZoom: z.optional(number),
  pointMaxZoom: z.optional(number),
  sceneSmoothingMs: z.optional(number),
  stationaryMs: z.optional(number),
  stationaryTolerance: z.optional(number),
  jumpThreshold: z.optional(number),
  transitionMs: z.optional(number),
});
const frame = z.tuple([time, number, number, number, flag]);
export const stabilization = z
  .strictObject({
    schemaVersion: z.int(),
    algorithm,
    trackingDetails: z.optional(
      z.strictObject({
        version: z.literal(1),
        algorithm,
        recalculated: flag,
        frames: z.array(frame),
        bins: z.array(number),
        crops: z.nullable(
          z.array(
            z.strictObject({
              ms: time,
              x: number,
              y: number,
              w: positive,
              h: positive,
              angle: z.optional(number),
              locked: flag,
            }),
          ),
        ),
        tracks: z.array(
          z.array(
            z.strictObject({
              sample: frame,
              recentReference: z.optional(z.strictObject({ ms: time, x: number, y: number })),
              motion: z.optional(
                z.strictObject({ dx: number, dy: number, roll: number, scale: number }),
              ),
            }),
          ),
        ),
      }),
    ),
    originBeatId: z.optional(text),
    originDraftId: z.optional(text),
    sourceEdit: z.optional(
      z.strictObject({
        ...interval,
        ...transforms,
        rotation: number,
        crop: z.optional(crop),
        holdEndMs: z.optional(time),
      }),
    ),
    fullSource: z.optional(flag),
    renderOptions: z.optional(
      z.strictObject({
        width: positive,
        height: positive,
        fps: positive,
        bitrate: positive,
        audio: z.strictObject({ sampleRate: positive, channels: positive }),
      }),
    ),
    sourceReferenceMs: z.optional(time),
    trackingWindow: z.optional(z.strictObject({ ...interval, referenceMs: time })),
    referenceMs: z.optional(time),
    durationMs: z.optional(positive),
    coordinateSpace: z.optional(text),
    mode: z.optional(z.enum(['scene', 'point'])),
    anchor: z.optional(z.strictObject(point)),
    strength: z.optional(number),
    zoom: z.optional(positive),
    cropPath: z.optional(
      z.strictObject({ version: z.literal(1), aspect: positive, w: positive, frames: text }),
    ),
    landmarks: z.optional(
      z.array(
        z.strictObject({
          point: z.strictObject(point),
          ...frameCounts,
          minimumLockedConfidence: z.nullable(number),
          meanLockedConfidence: z.nullable(number),
        }),
      ),
    ),
    sampledFrames: z.optional(count),
    lockedFrames: z.optional(count),
  })
  .check(
    z.refine(
      (s) => !s.cropPath || !!readStabilizationGeometry(JSON.stringify({ cropPath: s.cropPath })),
    ),
  );

const picture = { lineage: text, inMs: time, outMs: positive, speed: positive };
export const anchor = z.strictObject({
  version: z.literal([1, 2]),
  beats: z.array(z.strictObject({ ...picture, startMs: time, holdAtMs: z.optional(positive) })),
  measured: z.optional(z.array(z.strictObject({ ...picture, lengthMs: positive }))),
  still: z.optional(z.literal(true)),
  endsOnStill: z.optional(z.literal(true)),
  videoEnd: z.optional(z.strictObject({ lineage: text, outMs: positive, atMs: positive })),
  pictureRate: z.optional(positive),
  pictureRateChanges: z.optional(z.array(z.strictObject({ atMs: time, rate: positive }))),
});

const take = z
  .strictObject({
    id: text,
    name: z.nullable(text),
    pictureAnchor: z.nullable(anchor),
    assetId: asset,
    startMs: time,
    recordStartMs: z.nullable(time),
    durationMs: positive,
    trimStartMs: time,
    trimEndMs: time,
    playbackRate: number.check(z.gte(1), z.lte(MAX_VOICEOVER_RATE)),
    // Earlier Nearby documents stored only the two project-wide switches.
    muted: z.optional(flag),
    recordingId: z.optional(text.check(z.refine((id) => !!id.trim()))),
    transcriptModel: z.nullable(text),
    transcriptStatus: z.nullable(transcript.status),
    transcriptWords: z.nullable(words),
    captionEdit: z.nullable(words),
    replacedSequence: z.nullable(count),
    replacedTrimEndMs: z.nullable(time),
    sequence: count,
    createdAt: time,
  })
  .check(z.refine((t) => t.trimStartMs <= t.trimEndMs && t.trimEndMs <= t.durationMs));
const project = z.strictObject({
  description: z.nullable(text),
  descriptionGenerated: flag,
  titleCard: z.optional(z.nullable(text.check(z.refine(validTitleCard)))),
  isSummary: flag,
  summaryCutoffAt: z.nullable(time),
  tutorFormat: z.optional(z.enum(TUTOR_FORMAT_IDS)),
  captionY: z.nullable(unit),
  burnCaptions: flag,
  sourceAudioMuted: flag,
  voiceoverMuted: flag,
  captionsOff: flag,
  lastClipNumber: count,
  createdAt: time,
  voiceovers: z.array(take),
  merged: z.nullable(
    z.strictObject({
      timeline: text,
      model: z.nullable(text),
      status: z.enum(['processing', 'done', 'error']),
      lines: z.nullable(lines),
      editedLines: z.nullable(lines),
      durationMs: z.nullable(time),
      createdAt: time,
    }),
  ),
});
const beat = z
  .strictObject({
    addedAt: time,
    label: z.nullable(text),
    voiceoverLineage: z.nullable(text),
    isHook: z.optional(flag),
    source: z.optional(
      z.strictObject({
        draftId: z.string().check(z.regex(/^[\w-]{1,128}$/)),
        segmentId: z.string().check(z.regex(/^[\w-]{1,128}$/)),
      }),
    ),
    edit: z.nullable(edit),
    hold: z.nullable(z.strictObject({ atMs: positive, ms: count })),
    bakedFrom: z.nullable(
      z.strictObject({ assetId: asset, durationMs: positive, muted: z.optional(flag) }),
    ),
    stillImage: z.nullable(asset),
    stabilizationSource: z.nullable(asset),
    stabilization: z.nullable(stabilization),
    captionEdit: z.nullable(
      z
        .strictObject({ words, from: count, to: count })
        .check(z.refine((c) => c.from <= c.to && c.to <= c.words.length)),
    ),
    transcripts: z.array(z.strictObject(transcript)),
    spotlights: z.nullable(z.array(spot)),
  })
  .check(
    z.refine((b) => !!b.stabilization === !!b.stabilizationSource && !(b.bakedFrom && b.edit)),
  );

function decode<T>(schema: z.ZodMiniType<T>, raw: string | undefined): T | undefined {
  if (raw === undefined) return;
  try {
    if (typeof raw === 'string') return schema.parse(JSON.parse(raw));
  } catch {
    /* Do not include the untrusted input in a user-visible error. */
  }
  throw new Error('This Pulse has damaged or unsupported editor settings.');
}

export const projectMetadata = (raw?: string) => decode(project, raw);
export const beatMetadata = (raw?: string) => decode(beat, raw);
export { project as projectSchema, beat as beatSchema };
export type BeatMetadata = z.infer<typeof beat>;
export type ProjectMetadata = z.infer<typeof project>;

// Baked edits already have both media slots occupied. The legacy player ignores
// editState on those rows, so a new trim would disappear on export.
export function cutBounds(editor: string | undefined, sourceDurationMs: number) {
  return limits(beatMetadata(editor), sourceDurationMs);
}
function limits(data: BeatMetadata | undefined, sourceDurationMs: number) {
  const base = data?.edit?.baseWindow;
  return {
    startMs: base?.startMs ?? 0,
    endMs: base?.endMs ?? sourceDurationMs,
    locked: !!data?.bakedFrom,
  };
}

type SourceCut = Pick<
  Manifest['beats'][number],
  'editor' | 'sourceDurationMs' | 'startMs' | 'endMs'
>;
export function checkedBeat(b: SourceCut & { conflicts?: Manifest['beats'][number]['conflicts'] }) {
  const data = beatMetadata(b.editor);
  const { sourceDurationMs } = b;
  const bounds = limits(data, sourceDurationMs);
  const check = ({ startMs, endMs }: Pick<SourceCut, 'startMs' | 'endMs'>) => {
    if (
      ![startMs, endMs, sourceDurationMs].every(Number.isFinite) ||
      bounds.endMs > sourceDurationMs ||
      startMs < bounds.startMs ||
      endMs > bounds.endMs ||
      startMs >= endMs ||
      (bounds.locked && (startMs !== 0 || endMs !== sourceDurationMs))
    )
      throw new Error('This cut cannot be represented in the full editor.');
  };
  check(b);
  b.conflicts?.forEach(check);
  return data;
}

export function holdDuration(data: BeatMetadata | undefined, endMs: number) {
  if (data?.hold?.atMs === endMs) return data.hold.ms;
  const base = data?.edit?.baseWindow;
  return base && (base.holdAtMs ?? base.endMs) === endMs ? (base.holdEndMs ?? 0) : 0;
}

export function playbackDuration(editor: string | undefined, startMs: number, endMs: number) {
  const data = beatMetadata(editor);
  return (endMs - startMs) / (data?.edit?.speed ?? 1) + holdDuration(data, endMs);
}

export function includeBeatAssets(ids: Set<string>, b: SourceCut & { assetId: string }) {
  if (!validAssetId(b.assetId)) throw new Error('Invalid Pulse media reference.');
  ids.add(b.assetId);
  const d = checkedBeat(b);
  if (d?.bakedFrom) ids.add(d.bakedFrom.assetId);
  if (d?.stillImage) ids.add(d.stillImage);
  if (d?.stabilizationSource) ids.add(d.stabilizationSource);
}

/** Replaced originals and removed narration may be reachable only through an old edit. */
export function includeChangeAssets(ids: Set<string>, change: TimelineChange): void {
  function add(asset?: string | null) {
    if (asset == null) return;
    if (!validAssetId(asset)) throw new Error('Invalid history media reference.');
    ids.add(asset);
  }
  for (const take of change.editor?.voiceovers ?? []) add(take.assetId);
  for (const patch of change.beats ?? []) {
    add(patch.assetId);
    add(patch.editor?.bakedFrom?.assetId);
    add(patch.editor?.stillImage);
    add(patch.editor?.stabilizationSource);
  }
}

/** Every live media reference, including recovery sources for editable baked and stabilized beats. */
export function liveAssets(revision: Manifest): string[] {
  const ids = new Set<string>();
  const metadata = projectMetadata(revision.editor);
  for (const take of metadata?.voiceovers ?? []) ids.add(take.assetId);
  for (const b of revision.beats) includeBeatAssets(ids, b);
  return [...ids];
}

/** The transfer inventory also protects original recordings absent from the current timeline. */
export function referencedAssets(revision: Manifest): string[] {
  const ids = new Set(liveAssets(revision));
  for (const history of [revision.priorHistory, ...Object.values(revision.undoByWriter ?? {})])
    for (const id of history?.assets ?? []) {
      if (!validAssetId(id)) throw new Error('Invalid history media reference.');
      ids.add(id);
    }
  if (revision.archive)
    for (const id of [revision.archive.document, ...revision.archive.assets]) {
      if (!validAssetId(id)) throw new Error('Invalid history media reference.');
      ids.add(id);
    }
  for (const item of revision.activity ?? []) {
    if (item.deleted) includeBeatAssets(ids, item.deleted);
    if (item.change) includeChangeAssets(ids, item.change);
  }
  return [...ids];
}
