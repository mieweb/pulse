import { validTitleCard } from '@/core/title-card';
import { readCalloutData, validCallout } from '@/core/media/callout';
import type { SplitReceipt, TakenOutClips } from '@/db/drafts';
import type { ClipTranscript, Segment } from '@/db/schema';
import { editedThumbRelPath, isStillImagePath, thumbRelPath } from '@/utils/media-paths';

import { validVoiceoverAnchor } from '@/core/media/voiceover-placement';
import type { AddedStep, LegacyCutAnchors, Snapshot, Step } from '@/core/types/editor-history';

/** Versioned data only: coalescing windows and in-flight operations never survive a checkpoint. */
export type PersistedHistory = {
  version: 1;
  checkpoint: string;
  past: Step[];
  future: Step[];
};

export const HISTORY_MAX_STEPS = 100;
export const HISTORY_MAX_MEDIA_BYTES = 256 * 1024 * 1024;
export const HISTORY_MAX_JSON_BYTES = 2 * 1024 * 1024;

const BAD_HISTORY = 'The saved Undo history is damaged or unsupported.';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const isId = (value: unknown): value is string =>
  typeof value === 'string' &&
  idPattern.test(value) &&
  !['__proto__', 'constructor', 'prototype'].includes(value);
const nullableString = (value: unknown) => value === null || typeof value === 'string';
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const integer = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value);
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
const ids = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isId) && new Set(value).size === value.length;
const safePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith('drafts/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/** Omit absent beat titles so older readers can still open history for untitled clips. */
export function serializePersistedHistory(history: PersistedHistory): string {
  return JSON.stringify(history, function (key, value) {
    return key === 'title' && value === null && typeof this.durationMs === 'number'
      ? undefined
      : value;
  });
}

/** UTF-8 size without relying on a browser-only TextEncoder in React Native. */
function byteLength(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function captionFile(value: string | null): string | null {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!object(parsed) || !('file' in parsed)) return null;
    if (!safePath(parsed.file)) throw new Error(BAD_HISTORY);
    return parsed.file;
  } catch (error) {
    // Older caption values can contain unreadable text. Preserve it, as live rows do, but a
    // parsed file reference must be safe before it can ever reach file cleanup or an import.
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function validCaption(value: unknown): boolean {
  if (!nullableString(value)) return false;
  captionFile(value as string | null);
  return true;
}

function validSnapshot(value: unknown): value is Snapshot {
  if (!object(value) || !keys(value, ['order', 'edits', 'captions', 'captionY', 'fixedStillEnds']))
    return false;
  if (!ids(value.order) || !object(value.edits) || !object(value.captions)) return false;
  const order = new Set(value.order);
  return (
    (value.captionY === null ||
      (finite(value.captionY) && value.captionY >= 0 && value.captionY <= 1)) &&
    (value.fixedStillEnds === undefined ||
      (ids(value.fixedStillEnds) && value.fixedStillEnds.every((id) => order.has(id)))) &&
    Object.keys(value.edits).length === order.size &&
    Object.keys(value.captions).length === order.size &&
    Object.entries(value.edits).every(([id, edit]) => order.has(id) && nullableString(edit)) &&
    Object.entries(value.captions).every(([id, caption]) => order.has(id) && validCaption(caption))
  );
}

export function validTutorBeat(value: Record<string, unknown>): boolean {
  return (
    (value.isHook == null || typeof value.isHook === 'boolean') &&
    ((value.sourceDraftId == null && value.sourceSegmentId == null) ||
      (isId(value.sourceDraftId) && isId(value.sourceSegmentId)))
  );
}

function validRow(value: unknown, draftId: string): value is Segment {
  if (
    !object(value) ||
    !keys(value, [
      'id',
      'draftId',
      'order',
      'addedAt',
      'voiceoverLineage',
      'label',
      'title',
      'isHook',
      'sourceDraftId',
      'sourceSegmentId',
      'originalFilename',
      'stillImage',
      'stabilization',
      'stabilizationSource',
      'holdEndMs',
      'durationMs',
      'editedFilename',
      'editedDurationMs',
      'editState',
      'thumbnail',
      'captionEdit',
      'callouts',
    ])
  )
    return false;
  return (
    isId(value.id) &&
    value.draftId === draftId &&
    integer(value.order) &&
    value.order >= 0 &&
    (value.addedAt === undefined || (integer(value.addedAt) && value.addedAt >= 0)) &&
    (value.voiceoverLineage == null ||
      (typeof value.voiceoverLineage === 'string' &&
        isId(value.voiceoverLineage.replace(/^original:/, '')))) &&
    nullableString(value.label) &&
    (value.title == null || typeof value.title === 'string') &&
    validTutorBeat(value) &&
    safePath(value.originalFilename) &&
    (value.stabilizationSource == null
      ? value.stabilization == null
      : safePath(value.stabilizationSource) && typeof value.stabilization === 'string') &&
    (value.stillImage == null || isStillImagePath(value.stillImage)) &&
    (value.holdEndMs == null || (integer(value.holdEndMs) && value.holdEndMs >= 0)) &&
    finite(value.durationMs) &&
    value.durationMs >= 0 &&
    (value.editedFilename === null || safePath(value.editedFilename)) &&
    (value.editedDurationMs === null ||
      (finite(value.editedDurationMs) && value.editedDurationMs >= 0)) &&
    nullableString(value.editState) &&
    (value.thumbnail === null || safePath(value.thumbnail)) &&
    (value.callouts == null ||
      (typeof value.callouts === 'string' && !!readCalloutData(value.callouts))) &&
    validCaption(value.captionEdit)
  );
}

function validTranscript(value: unknown, rowIds: Set<string>): value is ClipTranscript {
  return (
    object(value) &&
    keys(value, ['segmentId', 'model', 'file', 'status', 'words', 'createdAt']) &&
    isId(value.segmentId) &&
    rowIds.has(value.segmentId) &&
    typeof value.model === 'string' &&
    value.model.length > 0 &&
    safePath(value.file) &&
    (value.status === 'done' || value.status === 'error') &&
    nullableString(value.words) &&
    finite(value.createdAt) &&
    value.createdAt >= 0
  );
}

function validTaken(value: unknown, draftId: string): value is TakenOutClips {
  if (
    !object(value) ||
    !keys(value, ['draftId', 'order', 'rows', 'transcripts', 'replaced']) ||
    value.draftId !== draftId ||
    !ids(value.order) ||
    !Array.isArray(value.rows) ||
    !value.rows.every((row) => validRow(row, draftId)) ||
    !Array.isArray(value.transcripts)
  )
    return false;
  const rowIds = new Set(value.rows.map((row) => row.id));
  const order = value.order;
  if (rowIds.size !== value.rows.length || !value.rows.every((row) => order.includes(row.id)))
    return false;
  if (!value.transcripts.every((row) => validTranscript(row, rowIds))) return false;
  const transcriptKeys = value.transcripts.map((row) => JSON.stringify([row.segmentId, row.model]));
  if (new Set(transcriptKeys).size !== transcriptKeys.length) return false;
  if (value.replaced !== undefined) {
    if (!Array.isArray(value.replaced) || !value.replaced.every((row) => validRow(row, draftId)))
      return false;
    if (new Set(value.replaced.map((row) => row.id)).size !== value.replaced.length) return false;
  }
  return true;
}

function validSplit(value: unknown, draftId: string): value is SplitReceipt {
  return (
    object(value) &&
    keys(value, ['before', 'rightId', 'firstInsertedId', 'fullyRemoved', 'appliedIds', 'hook']) &&
    (value.hook === undefined || value.hook === true) &&
    validTaken(value.before, draftId) &&
    isId(value.rightId) &&
    (value.fullyRemoved === undefined || typeof value.fullyRemoved === 'boolean') &&
    (value.appliedIds === undefined ||
      (ids(value.appliedIds) && value.fullyRemoved !== undefined)) &&
    (value.fullyRemoved !== true ||
      (value.firstInsertedId === undefined &&
        (value.appliedIds === undefined || value.appliedIds.length === 0))) &&
    (value.fullyRemoved !== false ||
      value.appliedIds === undefined ||
      value.appliedIds.includes(value.rightId)) &&
    (value.firstInsertedId === undefined ||
      (isId(value.firstInsertedId) && value.rightId !== value.firstInsertedId)) &&
    value.before.rows.length > 0 &&
    !value.before.rows.some((row) => row.id === value.rightId || row.id === value.firstInsertedId)
  );
}

function validLegacyCutAnchors(value: unknown): value is LegacyCutAnchors {
  if (!object(value) || !keys(value, ['after', 'before', 'holds']) || !object(value.before))
    return false;
  const { before, after, holds } = value;
  if (
    typeof after !== 'string' ||
    !validVoiceoverAnchor(after) ||
    !Object.entries(before).every(
      ([id, prior]) => isId(id) && nullableString(prior) && prior !== after,
    )
  )
    return false;
  if (holds === undefined) return Object.keys(before).length > 0;
  return (
    object(holds) &&
    Object.keys(holds).length > 0 &&
    Object.entries(holds).every(
      ([id, cuts]) =>
        isId(id) &&
        Array.isArray(cuts) &&
        cuts.length > 0 &&
        cuts.every(
          (c) =>
            object(c) &&
            keys(c, ['lineage', 'holdAtMs', 'startMs', 'inMs', 'fromMs', 'toMs']) &&
            typeof c.lineage === 'string' &&
            c.lineage.length > 0 &&
            finite(c.holdAtMs) &&
            c.holdAtMs > 0 &&
            finite(c.startMs) &&
            c.startMs >= 0 &&
            finite(c.inMs) &&
            c.inMs >= 0 &&
            finite(c.fromMs) &&
            c.fromMs > c.inMs &&
            finite(c.toMs) &&
            c.toMs >= 0 &&
            c.toMs < c.fromMs,
        ),
    )
  );
}

function validStep(value: unknown, draftId: string, direction: 'past' | 'future'): value is Step {
  if (!object(value)) return false;
  if (value.kind === 'titleCard') {
    return (
      keys(value, ['kind', 'before', 'after']) &&
      value.before !== value.after &&
      (value.before === null || validTitleCard(value.before)) &&
      (value.after === null || validTitleCard(value.after))
    );
  }
  if (value.kind === 'callout') {
    return (
      keys(value, ['kind', 'clipId', 'before', 'after', 'index', 'refinable']) &&
      isId(value.clipId) &&
      integer(value.index) &&
      value.index >= 0 &&
      (value.before === null || validCallout(value.before)) &&
      (value.after === null || validCallout(value.after)) &&
      (value.before !== null || value.after !== null) &&
      (value.before === null || value.after === null || value.before.id === value.after.id) &&
      (value.refinable === undefined || (value.refinable === true && value.before === null))
    );
  }
  if (value.kind === 'narrationCaption') {
    if (
      !keys(value, ['kind', 'takeId', 'before', 'after']) ||
      !isId(value.takeId) ||
      value.before === value.after
    )
      return false;
    const files = new Set<string>();
    for (const edit of [value.before, value.after]) {
      if (edit === null) continue;
      if (typeof edit !== 'string') return false;
      const file = captionFile(edit);
      if (!file || !Array.isArray(JSON.parse(edit).words)) return false;
      files.add(file);
    }
    return files.size === 1;
  }
  if (value.kind === 'state')
    return keys(value, ['kind', 'snapshot']) && validSnapshot(value.snapshot);
  if (!(
    value.kind === 'added' &&
    keys(value, ['kind', 'ids', 'taken', 'splits', 'batchKey', 'legacyAnchors']) &&
    ids(value.ids) &&
    (direction === 'past' ? value.taken === null : validTaken(value.taken, draftId)) &&
    (value.splits === undefined ||
      (Array.isArray(value.splits) && value.splits.every((split) => validSplit(split, draftId)))) &&
    (value.batchKey === undefined || typeof value.batchKey === 'string') &&
    (value.legacyAnchors === undefined ||
      (value.batchKey === undefined &&
        Array.isArray(value.splits) &&
        value.splits.length > 0 &&
        validLegacyCutAnchors(value.legacyAnchors)))
  ))
    return false;
  return validReplayRows(value as AddedStep);
}

/** A Redo can only restore rows that the same step's next Undo is able to take out. */
function validReplayRows(step: AddedStep): boolean {
  const additions = new Set(step.ids);
  const generated = new Set(step.ids);
  const originals = new Set<string>();
  for (const split of step.splits ?? []) {
    if (split.firstInsertedId !== undefined && !additions.has(split.firstInsertedId)) return false;
    if (split.appliedIds?.some((id) => !additions.has(id))) return false;
    if (
      split.fullyRemoved === true &&
      (additions.has(split.rightId) ||
        step.taken?.rows.some(
          (row) =>
            row.id === split.rightId || split.before.rows.some((before) => before.id === row.id),
        ))
    )
      return false;
    generated.add(split.rightId);
    for (const row of split.before.rows) originals.add(row.id);
  }
  if (!step.taken) return true;
  const replayable = new Set([...generated, ...originals]);
  return (
    step.taken.rows.every((row) => replayable.has(row.id)) &&
    (step.taken.replaced ?? []).every((row) => originals.has(row.id) && !generated.has(row.id))
  );
}

/** Null is an older draft with no history. Invalid non-null data is never partly hydrated. */
export function parsePersistedHistory(
  value: string | null | undefined,
  draftId: string,
): PersistedHistory | null {
  if (value == null) return null;
  if (!isId(draftId) || typeof value !== 'string' || byteLength(value) > HISTORY_MAX_JSON_BYTES)
    throw new Error(BAD_HISTORY);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(BAD_HISTORY);
  }
  if (
    !object(parsed) ||
    !keys(parsed, ['version', 'checkpoint', 'past', 'future']) ||
    parsed.version !== 1 ||
    typeof parsed.checkpoint !== 'string' ||
    !Array.isArray(parsed.past) ||
    !Array.isArray(parsed.future) ||
    parsed.past.length + parsed.future.length > HISTORY_MAX_STEPS ||
    !parsed.past.every((step) => validStep(step, draftId, 'past')) ||
    !parsed.future.every((step) => validStep(step, draftId, 'future'))
  )
    throw new Error(BAD_HISTORY);
  const history = parsed as PersistedHistory;
  const lineages = historyPictureLineages(history);
  // Early v1 checkpoints predate beat timestamps. Unknown dates use the schema's 0 fallback;
  // replay must never stamp them as newly recorded beats when the user presses Redo.
  for (const step of [...history.past, ...history.future]) {
    for (const taken of takenFrom(step)) {
      for (const row of [...taken.rows, ...(taken.replaced ?? [])]) {
        row.addedAt ??= 0;
        row.title ??= null;
        const lineage = lineages.get(row.id);
        if (lineage && row.voiceoverLineage == null) row.voiceoverLineage = lineage;
      }
    }
  }
  return history;
}

export function takenFrom(step: Step): TakenOutClips[] {
  return step.kind === 'added'
    ? [...(step.taken ? [step.taken] : []), ...(step.splits ?? []).map((split) => split.before)]
    : [];
}

/** Recover pre-lineage split identities from the actual edits, including dormant Redo rows. */
export function historyPictureLineages(history: PersistedHistory | null): Map<string, string> {
  const lineages = new Map<string, string>();
  if (!history) return lineages;
  for (const step of [...history.past, ...[...history.future].reverse()]) {
    if (step.kind !== 'added') continue;
    for (const split of step.splits ?? []) {
      if (split.fullyRemoved || split.before.rows.length !== 1) continue;
      const [parent] = split.before.rows;
      const lineage = parent.voiceoverLineage ?? lineages.get(parent.id) ?? parent.id;
      for (const id of split.appliedIds ?? [split.rightId]) lineages.set(id, lineage);
    }
  }
  return lineages;
}

/** All IDs, including snapshot-only and dormant IDs that have no live segment row. */
export function historyClipIds(history: PersistedHistory): Set<string> {
  const out = new Set<string>();
  for (const step of [...history.past, ...history.future]) {
    if (step.kind === 'callout') out.add(step.clipId);
    else if (step.kind === 'state') {
      step.snapshot.order.forEach((id) => out.add(id));
      Object.keys(step.snapshot.edits).forEach((id) => out.add(id));
      Object.keys(step.snapshot.captions).forEach((id) => out.add(id));
    } else if (step.kind === 'added') {
      step.ids.forEach((id) => out.add(id));
      for (const split of step.splits ?? []) {
        out.add(split.rightId);
        split.appliedIds?.forEach((id) => out.add(id));
        if (split.firstInsertedId !== undefined) out.add(split.firstInsertedId);
      }
      for (const taken of takenFrom(step)) {
        taken.order.forEach((id) => out.add(id));
        [...taken.rows, ...(taken.replaced ?? [])].forEach((row) => out.add(row.id));
        taken.transcripts.forEach((row) => out.add(row.segmentId));
      }
    }
  }
  return out;
}

/** Dormant row identities claim ownership too, before Redo brings them back into segments. */
export function historyOwnedClipIds(history: PersistedHistory): Set<string> {
  return new Set(
    [...history.past, ...history.future].flatMap((step) =>
      takenFrom(step).flatMap((taken) =>
        [...taken.rows, ...(taken.replaced ?? [])].map((row) => row.id),
      ),
    ),
  );
}

export type HistoryOwners = {
  clips: ReadonlyMap<string, string>;
  takes: ReadonlyMap<string, { draftId: string; filename: string }>;
};

/** Deleted snapshot-only IDs are valid; IDs owned by another draft can never be replayed here. */
export function assertHistoryOwnership(
  history: PersistedHistory,
  draftId: string,
  owners: HistoryOwners,
): void {
  for (const id of historyClipIds(history)) {
    const owner = owners.clips.get(id);
    if (owner !== undefined && owner !== draftId) throw new Error(BAD_HISTORY);
  }
  for (const step of [...history.past, ...history.future]) {
    if (step.kind === 'added' && step.legacyAnchors) {
      for (const id of [
        ...Object.keys(step.legacyAnchors.before),
        ...Object.keys(step.legacyAnchors.holds ?? {}),
      ]) {
        const owner = owners.takes.get(id);
        if (owner && owner.draftId !== draftId) throw new Error(BAD_HISTORY);
      }
    }
    if (step.kind !== 'narrationCaption') continue;
    const owner = owners.takes.get(step.takeId);
    if (
      owner &&
      (owner.draftId !== draftId || captionFile(step.before ?? step.after) !== owner.filename)
    )
      throw new Error(BAD_HISTORY);
  }
}

/** Files actually needed to replay a step; thumbnails are regenerable and aren't required. */
function requiredPaths(step: Step): Set<string> {
  const out = new Set<string>();
  const caption = (value: string | null) => {
    const file = captionFile(value);
    if (file) out.add(file);
  };
  if (step.kind === 'state') Object.values(step.snapshot.captions).forEach(caption);
  for (const taken of takenFrom(step)) {
    for (const row of [...taken.rows, ...(taken.replaced ?? [])]) {
      out.add(row.originalFilename);
      if (row.stabilizationSource) out.add(row.stabilizationSource);
      if (row.stillImage) out.add(row.stillImage);
      if (row.editedFilename) out.add(row.editedFilename);
      caption(row.captionEdit);
    }
    taken.transcripts.forEach((row) => out.add(row.file));
  }
  return out;
}

/** Sources needed for replay, excluding optional thumbnails that can be regenerated. */
export function requiredHistoryMediaPaths(history: PersistedHistory): Set<string> {
  return new Set([...history.past, ...history.future].flatMap((step) => [...requiredPaths(step)]));
}

/** Both project documents and SQLite backups must carry usable sources for dormant clips. */
export function missingHistoryMedia(
  history: PersistedHistory,
  available: ReadonlyMap<string, number>,
): boolean {
  return [...requiredHistoryMediaPaths(history)].some(
    (path) => !available.has(path) || (isStillImagePath(path) && available.get(path)! <= 0),
  );
}

/** Every reference, also covering pristine/baked thumbnails of dormant clips. */
export function historyMediaPaths(history: PersistedHistory): Set<string> {
  const out = new Set<string>();
  for (const step of [...history.past, ...history.future]) {
    requiredPaths(step).forEach((path) => out.add(path));
    for (const taken of takenFrom(step)) {
      for (const row of [...taken.rows, ...(taken.replaced ?? [])]) {
        out.add(thumbRelPath(row.draftId, row.id));
        if (row.thumbnail) out.add(row.thumbnail);
        if (row.editedFilename) out.add(editedThumbRelPath(row.editedFilename));
      }
    }
  }
  return out;
}

/** Copy every nested identity and file reference. Batch keys are only meaningful in an open UI. */
export function remapPersistedHistory(
  history: PersistedHistory,
  remap: {
    draftId: string;
    mapId: (id: string) => string;
    mapTakeId?: (id: string) => string | undefined;
    mapSource?: (row: Segment) => Partial<Pick<Segment, 'sourceDraftId' | 'sourceSegmentId'>>;
    mapPath: (path: string) => string;
    checkpoint?: string;
  },
): PersistedHistory {
  const { mapId, mapPath } = remap;
  const caption = (value: string | null) => {
    if (value === null || !captionFile(value)) return value;
    return JSON.stringify({ ...JSON.parse(value), file: mapPath(captionFile(value)!) });
  };
  const row = (value: Segment): Segment => ({
    ...value,
    ...remap.mapSource?.(value),
    addedAt: value.addedAt ?? 0,
    voiceoverLineage: value.voiceoverLineage ?? value.id,
    id: mapId(value.id),
    draftId: remap.draftId,
    originalFilename: mapPath(value.originalFilename),
    ...(value.stabilizationSource && { stabilizationSource: mapPath(value.stabilizationSource) }),
    stillImage: value.stillImage ? mapPath(value.stillImage) : null,
    editedFilename: value.editedFilename === null ? null : mapPath(value.editedFilename),
    thumbnail: value.thumbnail === null ? null : mapPath(value.thumbnail),
    captionEdit: caption(value.captionEdit),
  });
  const taken = (value: TakenOutClips): TakenOutClips => ({
    ...value,
    draftId: remap.draftId,
    order: value.order.map(mapId),
    rows: value.rows.map(row),
    transcripts: value.transcripts.map((transcript) => ({
      ...transcript,
      segmentId: mapId(transcript.segmentId),
      file: mapPath(transcript.file),
    })),
    ...(value.replaced ? { replaced: value.replaced.map(row) } : {}),
  });
  const cutAnchors = (anchors: LegacyCutAnchors) => {
    const remapTakes = <T>(values: Record<string, T>) =>
      Object.fromEntries(
        Object.entries(values).flatMap(([oldId, value]) => {
          const id = remap.mapTakeId?.(oldId);
          return id ? [[id, value]] : [];
        }),
      );
    const before = remapTakes(anchors.before);
    const holds = remapTakes(anchors.holds ?? {});
    // A deleted take travels without its recording. Picture Undo still transfers in full.
    return Object.keys(before).length || Object.keys(holds).length
      ? {
          legacyAnchors: {
            before,
            after: anchors.after,
            ...(Object.keys(holds).length && { holds }),
          },
        }
      : {};
  };
  const step = (value: Step): Step[] => {
    if (value.kind === 'titleCard') return [value]; // Source clocks survive a project copy.
    if (value.kind === 'callout') return [{ ...value, clipId: mapId(value.clipId) }];
    if (value.kind === 'narrationCaption') {
      // Text-only history cannot resurrect a deleted take or independently retain its CAF.
      const takeId = remap.mapTakeId?.(value.takeId);
      return takeId
        ? [{ ...value, takeId, before: caption(value.before), after: caption(value.after) }]
        : [];
    }
    return [
      value.kind === 'state'
        ? {
            kind: 'state',
            snapshot: {
              ...value.snapshot,
              order: value.snapshot.order.map(mapId),
              ...(value.snapshot.fixedStillEnds && {
                fixedStillEnds: value.snapshot.fixedStillEnds.map(mapId),
              }),
              edits: Object.fromEntries(
                Object.entries(value.snapshot.edits).map(([id, edit]) => [mapId(id), edit]),
              ),
              captions: Object.fromEntries(
                Object.entries(value.snapshot.captions).map(([id, value]) => [
                  mapId(id),
                  caption(value),
                ]),
              ),
            },
          }
        : {
            kind: 'added',
            ids: value.ids.map(mapId),
            taken: value.taken ? taken(value.taken) : null,
            ...(value.legacyAnchors ? cutAnchors(value.legacyAnchors) : {}),
            ...(value.splits
              ? {
                  splits: value.splits.map((split) => ({
                    before: taken(split.before),
                    rightId: mapId(split.rightId),
                    ...(split.hook && { hook: true as const }),
                    ...(split.fullyRemoved !== undefined
                      ? { fullyRemoved: split.fullyRemoved }
                      : {}),
                    ...(split.appliedIds !== undefined
                      ? { appliedIds: split.appliedIds.map(mapId) }
                      : {}),
                    ...(split.firstInsertedId !== undefined
                      ? { firstInsertedId: mapId(split.firstInsertedId) }
                      : {}),
                  })),
                }
              : {}),
          },
    ];
  };
  return {
    version: 1,
    checkpoint: remap.checkpoint ?? history.checkpoint,
    past: history.past.flatMap(step),
    future: history.future.flatMap(step),
  };
}

/**
 * Retain a contiguous chain nearest the present on each stack, bounded by steps, JSON and unique
 * history-only media bytes. A missing source drops its step and every farther step on that stack.
 * Eviction starts with the oldest Undo, then the farthest Redo; it never deletes a file itself.
 */
export function trimPersistedHistory(
  history: PersistedHistory,
  sizeOf: (path: string) => number | null,
  livePaths: ReadonlySet<string> = new Set(),
): PersistedHistory {
  const sizes = new Map<string, number | null>();
  const size = (path: string) => {
    if (!sizes.has(path)) {
      const measured = sizeOf(path);
      sizes.set(
        path,
        measured !== null && Number.isFinite(measured) && measured >= 0 ? measured : null,
      );
    }
    return sizes.get(path)!;
  };
  const usable = (stack: Step[]) => {
    let from = 0;
    stack.forEach((step, index) => {
      if ([...requiredPaths(step)].some((path) => size(path) === null)) from = index + 1;
    });
    return stack.slice(from);
  };
  const out: PersistedHistory = {
    ...history,
    past: usable(history.past),
    future: usable(history.future),
  };
  const tooLarge = () => {
    if (out.past.length + out.future.length > HISTORY_MAX_STEPS) return true;
    if (byteLength(serializePersistedHistory(out)) > HISTORY_MAX_JSON_BYTES) return true;
    let total = 0;
    for (const path of historyMediaPaths(out)) {
      if (livePaths.has(path)) continue;
      total += Math.max(0, size(path) ?? 0);
      if (total > HISTORY_MAX_MEDIA_BYTES) return true;
    }
    return false;
  };
  while ((out.past.length || out.future.length) && tooLarge()) {
    if (out.past.length) out.past = out.past.slice(1);
    else out.future = out.future.slice(1);
  }
  return out;
}
