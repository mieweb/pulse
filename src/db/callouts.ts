import { and, eq } from 'drizzle-orm';

import {
  calloutsFromSegment,
  calloutLineage,
  matchesCalloutSource,
  readCalloutData,
  validCallout,
  type Callout,
  type CalloutData,
} from '@/core/media/callout';
import { sameFollowTrack } from '@/core/media/callout-follow';
import type { CalloutStep } from '@/core/types/editor-history';
import { renderKey } from '@/utils/segment-window';
import { acceptUndoAddition } from '@/core/undo-additions';
import {
  additionHistoryBefore,
  checkpointHistoryStacks,
  type AdditionHistory,
} from './addition-history';
import { db, expoDb } from './client';
import { beginDraftMutation, dropHistoryFiles } from './drafts';
import { drafts, segments } from './schema';

export { calloutsFromSegment, type Callout };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const overlayColumns = {
  id: segments.id,
  callouts: segments.callouts,
  voiceoverLineage: segments.voiceoverLineage,
};

export function calloutRowsQuery(draftId: string) {
  return db.select(overlayColumns).from(segments).where(eq(segments.draftId, draftId));
}
export async function loadCallouts(draftId: string): Promise<Callout[]> {
  return calloutRowsQuery(draftId).all().flatMap(calloutsFromSegment);
}
export function captionBurnQuery(draftId: string) {
  return db
    .select({
      id: drafts.id,
      enabled: drafts.burnCaptions,
      captionsOff: drafts.captionsOff,
      uploadStatus: drafts.uploadStatus,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}
export function getBurnCaptions(draftId: string): boolean {
  return captionBurnQuery(draftId).get()?.enabled ?? false;
}
export async function setBurnCaptions(draftId: string, enabled: boolean): Promise<void> {
  await beginDraftMutation(draftId);
  if (
    !db
      .update(drafts)
      .set({ burnCaptions: enabled, lastModified: Date.now() })
      .where(eq(drafts.id, draftId))
      .run().changes
  )
    throw new Error('This project no longer exists.');
}

const same = (a: CalloutData | null, b: CalloutData | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.type === b.type &&
    a.text === b.text &&
    a.frameMs === b.frameMs &&
    a.endMode === b.endMode &&
    (a.keepLoss ?? false) === (b.keepLoss ?? false) &&
    a.holdAtMs === b.holdAtMs &&
    a.sourceLineage === b.sourceLineage &&
    a.x === b.x &&
    a.y === b.y &&
    a.startMs === b.startMs &&
    a.endMs === b.endMs &&
    sameFollowTrack(a.follow, b.follow));

function write(
  tx: Tx,
  draftId: string,
  clipId: string,
  before: CalloutData | null,
  after: CalloutData | null,
  index?: number,
  requireActiveSource = false,
  expectedSourceKey?: string,
): number | null {
  const filter = and(eq(segments.id, clipId), eq(segments.draftId, draftId));
  // A slow direct placement has no prior callout to compare. A split can preserve its old
  // clip ID and lineage while the tapped picture now belongs to the other half.
  const source =
    expectedSourceKey === undefined ? undefined : tx.select().from(segments).where(filter).get();
  if (expectedSourceKey !== undefined && (!source || renderKey(source) !== expectedSourceKey))
    return null;
  const row = source ?? tx.select(overlayColumns).from(segments).where(filter).get();
  if (!row) return null;
  if (requireActiveSource && !matchesCalloutSource((after ?? before)!, calloutLineage(row)))
    return null;
  const items = readCalloutData(row.callouts);
  const i = items.findIndex((v) => v.id === (before ?? after)?.id);
  if (!same(items[i] ?? null, before)) return null;
  const at = i < 0 ? Math.min(index ?? items.length, items.length) : i;
  items.splice(at, i < 0 ? 0 : 1, ...(after ? [after] : []));
  tx.update(segments)
    .set({ callouts: items.length ? JSON.stringify(items) : null })
    .where(filter)
    .run();
  tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
  return at;
}
async function publish(draftId: string, committed: AdditionHistory) {
  acceptUndoAddition(draftId, committed.stacks);
  if (committed.removed.length)
    await dropHistoryFiles(committed.removed).catch((error) =>
      console.warn('[undo] callout cleanup', error),
    );
}

/** Record one explicit editor action, or fold the asynchronous detected end into its creation. */
export async function editCallout(
  draftId: string,
  clipId: string,
  before: CalloutData | null,
  after: CalloutData | null,
  mode: 'edit' | 'place' | 'refine',
  pending?: () => boolean,
  detectionCurrent?: () => boolean,
  expectedSourceKey?: string,
): Promise<boolean> {
  if (
    (before && !validCallout(before)) ||
    (after && !validCallout(after)) ||
    (before && after && before.id !== after.id)
  )
    throw new Error('Invalid spotlight.');
  if (same(before, after) || detectionCurrent?.() === false) return false;
  await beginDraftMutation(draftId);
  const committed = db.transaction((tx) => {
    if (detectionCurrent?.() === false) return null;
    const history = additionHistoryBefore(expoDb, draftId);
    const past = [...(history?.past ?? [])];
    let refine = -1;
    if (mode === 'refine') {
      // A redo replays the recorded end. A manual trim, a clip split or a history branch
      // can have replaced the picture/timing underneath the original reference frame.
      refine = past.findIndex(
        (s) =>
          s.kind === 'callout' &&
          s.clipId === clipId &&
          s.refinable === true &&
          same(s.after, before),
      );
      if (
        refine < 0 ||
        history?.future.length ||
        past
          .slice(refine + 1)
          .some(
            (s) =>
              s.kind !== 'callout' ||
              (s.clipId === clipId && (s.before ?? s.after)?.id === before?.id),
          )
      )
        return null;
    }
    const index = write(tx, draftId, clipId, before, after, undefined, true, expectedSourceKey);
    if (index == null) {
      if (mode === 'refine') return null;
      throw new Error('The spotlight changed. Try again.');
    }
    let step: CalloutStep | undefined;
    if (mode === 'refine' && !after)
      past.splice(refine, 1); // cold probe found a letterbox tap
    else {
      step = {
        kind: 'callout',
        clipId,
        before: mode === 'refine' ? null : before,
        after,
        index,
        ...(mode === 'place' ? { refinable: true as const } : {}),
      };
      if (mode === 'refine') past[refine] = step;
      else past.push(step);
    }
    return checkpointHistoryStacks(
      expoDb,
      tx,
      draftId,
      history,
      { past, future: [] },
      step,
      pending?.(),
    );
  });
  if (!committed) return false;
  await publish(draftId, committed);
  return true;
}

export async function replayCallout(
  draftId: string,
  step: CalloutStep,
  direction: 'undo' | 'redo',
  pending?: () => boolean,
): Promise<void> {
  await beginDraftMutation(draftId);
  const committed = db.transaction((tx) => {
    const history = additionHistoryBefore(expoDb, draftId);
    const undo = direction === 'undo';
    const from = undo ? 'past' : 'future';
    const to = undo ? 'future' : 'past';
    const top = history?.[from].at(-1);
    if (
      !history ||
      top?.kind !== 'callout' ||
      step.clipId !== top.clipId ||
      !same(step.before, top.before) ||
      !same(step.after, top.after)
    )
      throw new Error('The editor history changed. Try again.');
    const applied = write(
      tx,
      draftId,
      top.clipId,
      undo ? top.after : top.before,
      undo ? top.before : top.after,
      top.index,
    );
    const retained: CalloutStep = { ...top };
    delete retained.refinable;
    const stacks = { past: history.past, future: history.future };
    stacks[from] = stacks[from].slice(0, -1);
    if (applied !== null) stacks[to] = [...stacks[to], retained];
    return checkpointHistoryStacks(
      expoDb,
      tx,
      draftId,
      history,
      stacks,
      applied === null ? undefined : retained,
      pending?.(),
    );
  });
  await publish(draftId, committed);
}
