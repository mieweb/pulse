import { equalityDeep } from 'lib0/function';
import { uuidv4 } from 'lib0/random';
import * as z from 'zod/v4-mini';

import { beatMetadata, checkedBeat, validAssetId } from './editor-metadata';
import type { BeatInput, EditorRevision, Manifest } from './replica';
import { validateTimelineChange, type TimelineChange } from './timeline-change';

const key = z.string().check(z.regex(/^[A-Za-z0-9_-]{1,128}$/));
const asset = z.string().check(z.refine(validAssetId));
const archive = z.strictObject({ document: asset, assets: z.array(asset) });
const beat = z.strictObject({
  id: key,
  title: z.string(),
  assetId: asset,
  sourceDurationMs: z.number(),
  startMs: z.number(),
  endMs: z.number(),
  caption: z.string(),
  editor: z.optional(z.string()),
});
const entry = z.strictObject({
  id: z.string().check(z.regex(/^[A-Za-z0-9_:-]+$/)),
  kind: z.enum([
    'add',
    'delete',
    'restore',
    'move',
    'rename',
    'trim',
    'caption',
    'edit',
    'project',
    'undo',
    'redo',
  ]),
  beatId: z.optional(key),
  title: z.optional(z.string()),
  deleted: z.optional(beat),
  previous: z.optional(key),
  next: z.optional(key),
  change: z.optional(z.custom<TimelineChange>()),
});
export type SharedActivity = z.infer<typeof entry>;
export type SharedArchive = z.infer<typeof archive>;
export type SharedRemoval = {
  receiptId: string;
  deleted: BeatInput;
  previous?: string;
  next?: string;
};

export function checkAnchors(id: string, previous?: string, next?: string) {
  if (
    (previous !== undefined &&
      (!key.safeParse(previous).success || previous === id || previous === next)) ||
    (next !== undefined && (!key.safeParse(next).success || next === id))
  )
    throw new Error('Invalid shared beat position.');
}

export function validateSharedHistory({
  activity,
  archive: files,
}: Pick<Manifest, 'archive' | 'activity'>) {
  if (files !== undefined && (!archive.safeParse(files).success || !activity))
    throw new Error('Invalid shared history archive.');
  if (activity === undefined) return;
  if (!Array.isArray(activity)) throw new Error('Invalid shared activity.');
  const ids = new Set<string>();
  for (const item of activity) {
    if (
      !entry.safeParse(item).success ||
      ids.has(item.id) ||
      (item.kind !== 'project' && item.kind !== 'undo' && item.kind !== 'redo' && !item.beatId) ||
      (item.kind === 'delete') !== !!item.deleted ||
      (item.deleted && item.deleted.id !== item.beatId) ||
      (!item.deleted && (item.previous !== undefined || item.next !== undefined))
    )
      throw new Error('Invalid shared activity.');
    ids.add(item.id);
    if (item.change !== undefined) validateTimelineChange(item.change);
    if (item.deleted) {
      checkAnchors(item.deleted.id, item.previous, item.next);
      checkedBeat(item.deleted);
    }
  }
}

/** Copy only portable beat fields. A live manifest may also contain conflict proposals and
 * derived durations, which never belong in a new recording or an archived deletion. */
export function archivedBeat(input: BeatInput) {
  const {
    id,
    title,
    assetId,
    sourceDurationMs,
    startMs = 0,
    endMs = sourceDurationMs,
    caption = '',
    editor,
  } = input;
  const copy = {
    id,
    title,
    assetId,
    sourceDurationMs,
    startMs,
    endMs,
    caption,
    ...(editor !== undefined && { editor }),
  };
  if (!beat.safeParse(copy).success) throw new Error('Invalid archived beat.');
  checkedBeat(copy);
  return copy;
}

// Preview and publication must place the same beat at the same position.
// An earlier neighbor takes precedence when both anchors survived a reorder.
export function planRestore(
  live: EditorRevision['beats'],
  input: BeatInput,
  previous?: string,
  next?: string,
) {
  const beat = archivedBeat(input);
  checkAnchors(beat.id, previous, next);
  if (live.some((b) => b.id === beat.id)) throw new Error('This beat is already on the timeline.');
  const left = live.findIndex((b) => b.id === previous);
  const right = live.findIndex((b) => b.id === next);
  const at = left >= 0 ? left + 1 : right >= 0 ? right : live.length;
  return {
    beat,
    anchor: live[at - 1]?.id ?? null,
    beats: [...live.slice(0, at), beat, ...live.slice(at)],
  };
}

export function activityEntry(
  kind: SharedActivity['kind'],
  target?: Pick<BeatInput, 'id' | 'title'>,
  id = uuidv4(),
): SharedActivity {
  return { id, kind, ...(target && { beatId: target.id, title: target.title }) };
}

export function deletionEntry({
  deleted,
  previous,
  next,
  receiptId,
}: SharedRemoval): SharedActivity {
  checkAnchors(deleted.id, previous, next);
  return {
    id: receiptId,
    kind: 'delete',
    beatId: deleted.id,
    title: deleted.title,
    deleted: archivedBeat(deleted),
    ...(previous && { previous }),
    ...(next && { next }),
  };
}

export function removalAt(beats: BeatInput[], index: number): SharedRemoval {
  return {
    receiptId: uuidv4(),
    deleted: beats[index],
    previous: beats[index - 1]?.id,
    next: beats[index + 1]?.id,
  };
}

// Materializing a beat makes its implicit lineage explicit. That normalization
// is not a user edit, including on timelines created by older versions.
function comparableSettings(beat: BeatInput) {
  const data = beatMetadata(beat.editor);
  return data && { ...data, voiceoverLineage: data.voiceoverLineage ?? beat.id };
}

/** One editor submission can contain several operations. A clip may even have been
 * recorded and deleted while offline, before either state reached the document. */
export function editorActivity(
  before: EditorRevision,
  after: EditorRevision,
  kept: Set<string>,
  known: Set<string>,
  exists: (id: string) => boolean,
  projectChanged: boolean,
) {
  const result: SharedActivity[] = [];
  const prior = new Map(before.beats.map((b) => [b.id, b]));
  const live = new Set(after.beats.map((b) => b.id));
  const removed = new Set<string>();
  for (const receipt of after.removals ?? []) {
    if (known.has(receipt.receiptId)) continue;
    known.add(receipt.receiptId);
    const { deleted } = receipt;
    if (removed.has(deleted.id)) result.push(activityEntry('restore', deleted));
    else if (!prior.has(deleted.id) && !exists(deleted.id))
      result.push(activityEntry('add', deleted));
    result.push(deletionEntry(receipt));
    removed.add(deleted.id);
  }
  before.beats.forEach(({ id }, i) => {
    if (!live.has(id) && !removed.has(id)) result.push(deletionEntry(removalAt(before.beats, i)));
  });
  for (const b of after.beats) {
    const old = prior.get(b.id);
    if (!old || removed.has(b.id)) {
      result.push(activityEntry(removed.has(b.id) || exists(b.id) ? 'restore' : 'add', b));
      if (!old) continue;
    }
    if (!kept.has(b.id)) result.push(activityEntry('move', b));
    if (old.title !== b.title) result.push(activityEntry('rename', b));
    if (old.caption !== b.caption) result.push(activityEntry('caption', b));
    if (old.startMs !== b.startMs || old.endMs !== b.endMs) result.push(activityEntry('trim', b));
    if (
      old.assetId !== b.assetId ||
      old.sourceDurationMs !== b.sourceDurationMs ||
      (old.editor !== b.editor && !equalityDeep(comparableSettings(old), comparableSettings(b)))
    )
      result.push(activityEntry('edit', b));
  }
  if (projectChanged || (!result.length && before.editor !== after.editor))
    result.push({ ...activityEntry('project'), title: after.title });
  return result;
}
