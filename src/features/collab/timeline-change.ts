import { equalityDeep } from 'lib0/function';
import * as z from 'zod/v4-mini';

import {
  beatSchema,
  includeBeatAssets,
  projectMetadata,
  projectSchema,
  validAssetId,
} from './editor-metadata';
import type { EditorRevision } from './replica';

const id = z.string().check(z.regex(/^[\w-]{1,128}$/));
const fields = z.object({
  title: z.string(),
  caption: z.string(),
  assetId: z.string(),
  sourceDurationMs: z.number().check(z.positive()),
  startMs: z.number().check(z.nonnegative()),
  endMs: z.number().check(z.positive()),
});
// Only the changed fields travel. The invariants spanning several fields (e.g. a baked
// source cannot also have a speed edit) are checked on the reconstructed beat.
const beat = z.strictObject({
  id,
  ...z.partial(fields).shape,
  // An older replica may use opaque media IDs. Only newly journaled references
  // can enter the transfer inventory, and those must name verified originals.
  assetId: z.optional(z.string().check(z.refine(validAssetId))),
  editor: z.nullish(z.partial(z.strictObject(beatSchema.shape))),
});
const changeSchema = z.strictObject({
  title: z.optional(z.string()),
  editor: z.nullish(z.partial(projectSchema)),
  remove: z.optional(z.array(id)),
  order: z.optional(z.array(id)),
  beats: z.optional(z.array(beat)),
});
export type TimelineChange = z.infer<typeof changeSchema>;

function invalid() {
  return new Error('Invalid timeline change.');
}

export function validateTimelineChange(change: TimelineChange): void {
  if (!changeSchema.safeParse(change).success || !Object.keys(change).length) throw invalid();
  const touched = [...(change.remove ?? []), ...(change.beats ?? []).map((b) => b.id)];
  if (
    new Set(touched).size !== touched.length ||
    (change.order && new Set(change.order).size !== change.order.length)
  )
    throw invalid();
}

function priorFields<T extends object>(before: T, after?: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(before).filter(([key, value]) => !equalityDeep(value, after?.[key as keyof T])),
  ) as Partial<T>;
}

// Preserve the original JSON field order. Merged transcript signatures include the
// serialized beat metadata. The editor encodes optional values within these fields.
function priorSettings(before?: string, after?: string) {
  if (before === after) return;
  if (before === undefined) return null;
  const previous = JSON.parse(before);
  if (after === undefined) return previous;
  const current = JSON.parse(after);
  const patch = priorFields(previous, current);
  // A null inverse removes the optional card, preserving the exact older document stamp.
  const clear = current.titleCard && previous.titleCard === undefined;
  if (clear) delete current.titleCard;
  const restore = JSON.stringify({ ...current, ...patch }) === before ? patch : previous;
  if (clear) return { ...restore, titleCard: null };
  return Object.keys(restore).length ? restore : undefined;
}

/** Store one inverse patch per committed change, independent of the bounded Undo cursor.
 * Appending a recording costs one ID, and a speed adjustment omits unchanged transcripts. */
export function timelineChange(
  before: EditorRevision,
  after: EditorRevision,
): TimelineChange | undefined {
  if (before.id !== after.id) throw invalid();
  const change: TimelineChange = {};
  if (before.title !== after.title) change.title = before.title;
  const editor = priorSettings(before.editor, after.editor);
  if (editor !== undefined) change.editor = editor;
  const previousIds = new Set(before.beats.map((b) => b.id));
  const current = new Map(after.beats.map((b) => [b.id, b]));
  const remove = [...current.keys()].filter((key) => !previousIds.has(key));
  if (remove.length) change.remove = remove;
  const remaining = [...current.keys()].filter((key) => previousIds.has(key));
  if (before.beats.some((b, index) => b.id !== remaining[index])) change.order = [...previousIds];

  for (const old of before.beats) {
    const next = current.get(old.id);
    const patch = priorFields(fields.parse(old), next);
    const settings = priorSettings(old.editor, next?.editor);
    if (settings === undefined && !Object.keys(patch).length) continue;
    (change.beats ??= []).push({
      id: old.id,
      ...patch,
      ...(settings !== undefined && { editor: settings }),
    });
  }
  if (!Object.keys(change).length) return;
  validateTimelineChange(change);
  return change;
}

function rewindSettings(current: string | undefined, patch?: object | null) {
  if (patch === undefined) return current;
  if (patch === null) return;
  const settings = current && JSON.parse(current);
  // Adding optional tutor fields makes the complete prior settings smaller than the
  // current object. Merging that full record would leave a hook in the pre-hook cut.
  const replace =
    !settings ||
    Object.keys(patch).length === Object.keys(settings).length ||
    ('addedAt' in patch && beatSchema.safeParse(patch).success) ||
    ('isSummary' in patch && projectSchema.safeParse(patch).success);
  const restored = replace ? { ...patch } : { ...settings, ...patch };
  if (restored.titleCard === null) delete restored.titleCard;
  return JSON.stringify(restored);
}

/** Walk the private history newest first. A patch applies to the cut directly after it. */
export function rewindTimeline(after: EditorRevision, change: TimelineChange): EditorRevision {
  validateTimelineChange(change);
  const editor = rewindSettings(after.editor, change.editor);
  projectMetadata(editor);
  const prior = new Map(after.beats.map((b) => [b.id, b]));
  for (const key of change.remove ?? []) if (!prior.delete(key)) throw invalid();
  for (const patch of change.beats ?? []) {
    const next = prior.get(patch.id);
    if (!next && !change.order) throw invalid();
    const settings = rewindSettings(next?.editor, patch.editor);
    const restored = {
      id: patch.id,
      ...fields.parse({ ...next, ...patch }),
      ...(settings !== undefined && { editor: settings }),
    };
    includeBeatAssets(new Set(), restored);
    prior.set(patch.id, restored);
  }
  const order = change.order ?? [...prior.keys()];
  if (order.length !== prior.size) throw invalid();
  return {
    id: after.id,
    title: change.title ?? after.title,
    ...(editor !== undefined && { editor }),
    beats: order.map((key) => {
      const row = prior.get(key);
      if (!row) throw invalid();
      return row;
    }),
  };
}
