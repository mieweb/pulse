import { asc, desc, eq } from 'drizzle-orm';

import {
  voiceoverHoldCuts,
  replayVoiceoverHoldCuts,
  EMPTY_VOICEOVER_ANCHOR,
  narratedStillLineage,
  narratedStillStart,
  narrationHoldFrames,
  type AnchoredVoiceoverPart,
} from '@/core/media/voiceover-placement';
import { extendStillVideo } from '@/utils/video';
import {
  canNarrateStill,
  retainedPictureHold,
  editWithPictureHold,
  parseEdit,
  sameHoldFrame,
  segmentEditValue,
  clipRender,
  STILL_FALLBACK_MS,
  narratedStillMs,
  effMs,
  voiceoverPictureSignature,
} from '@/utils/segment-window';
import { db, expoDb } from './client';
import {
  additionHistoryBefore,
  checkpointHistoryStacks,
  trimAdditionHistory,
} from './addition-history';
import type { PersistedHistory } from './persisted-history';
import type { Step } from '@/core/types/editor-history';
import { acceptUndoAddition, undoAdditionSnapshot, type UndoStacks } from '@/core/undo-additions';
import { noteHeldFiles } from './held-files';
import { LibraryError } from './host-context';
import { segments, voiceoverTakes, type Segment } from './schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const changed = () =>
  new LibraryError('invalid_options', 'The still changed. Open it again to record a voiceover.');

export async function prepareNarratedStill(
  draftId: string,
  segmentId: string,
  recording: { startMs: number; audibleMs: number; layout?: { starts: readonly number[] } },
  revision: string,
  expectedPicture?: string,
) {
  const picture = db
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order))
    .all();
  const signature = voiceoverPictureSignature(picture);
  const segment = picture.find((s) => s.id === segmentId);
  if (!segment || !canNarrateStill(segment) || (expectedPicture && signature !== expectedPicture))
    throw changed();
  const index = picture.indexOf(segment);
  const stillStartMs =
    recording.layout?.starts.length === picture.length
      ? recording.layout.starts[index]
      : picture.slice(0, index).reduce((ms, s) => ms + effMs(s), 0);
  const tail = recording.startMs + recording.audibleMs - stillStartMs;
  if (tail <= 0) throw changed();
  const durationMs = narratedStillMs(tail);
  const prior = latestStillTake(db, draftId, segment.voiceoverLineage ?? segment.id);
  const newFile =
    durationMs > segment.durationMs
      ? await extendStillVideo(
          draftId,
          segment.originalFilename,
          segment.stillImage,
          durationMs,
          revision,
        )
      : undefined;
  return {
    segmentId,
    signature,
    durationMs,
    stillStartMs,
    newFile,
    source: segment.originalFilename,
    prior,
  };
}

type Prepared = Awaited<ReturnType<typeof prepareNarratedStill>>;

function draftTakes(tx: Tx | typeof db, draftId: string) {
  return tx
    .select({
      id: voiceoverTakes.id,
      startMs: voiceoverTakes.startMs,
      trimStartMs: voiceoverTakes.trimStartMs,
      trimEndMs: voiceoverTakes.trimEndMs,
      playbackRate: voiceoverTakes.playbackRate,
      pictureAnchor: voiceoverTakes.pictureAnchor,
    })
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(desc(voiceoverTakes.sequence))
    .all();
}

function latestStillTake(tx: Tx | typeof db, draftId: string, lineage: string) {
  return draftTakes(tx, draftId).find(
    (take) =>
      take.trimEndMs > take.trimStartMs &&
      narratedStillLineage(take.pictureAnchor) === lineage &&
      stillTailMs(take) > 0,
  );
}

function stillTailMs(take: {
  pictureAnchor: string | null;
  startMs: number;
  trimStartMs: number;
  trimEndMs: number;
  playbackRate: number;
}) {
  return (
    (take.trimEndMs - take.trimStartMs) / take.playbackRate +
    take.startMs -
    (narratedStillStart(take.pictureAnchor) ?? take.startMs)
  );
}

/** A split/cut redo was authored for the former movie. Discard it and the steps that depend on
 * those ranges. Other steps still use the same source photo and timeline identities. */
function rebaseStillStack(stack: Step[], segment: Segment, durationMs: number): Step[] {
  let from = 0;
  stack.forEach((step, index) => {
    if (
      step.kind === 'added' &&
      step.splits?.some((s) => s.before.rows.some((r) => r.id === segment.id))
    )
      from = index + 1;
  });
  return stack.slice(from).map((step) => {
    if (step.kind !== 'state') return step;
    const { snapshot } = step;
    const value = snapshot.edits[segment.id];
    const edit = parseEdit(value);
    if (
      !value ||
      !edit ||
      edit.baseWindow ||
      edit.startMs !== 0 ||
      snapshot.fixedStillEnds?.includes(segment.id)
    )
      return step;
    if (edit.endMs === segment.durationMs) {
      const resized = JSON.stringify({ ...JSON.parse(value), endMs: durationMs });
      return {
        ...step,
        snapshot: { ...snapshot, edits: { ...snapshot.edits, [segment.id]: resized } },
      };
    }
    // A deliberate trim can coincide with the new duration. Remember that boundary so a
    // subsequent retake cannot mistake it for a whole-still edit.
    if (edit.endMs === durationMs)
      return {
        ...step,
        snapshot: { ...snapshot, fixedStillEnds: [...(snapshot.fixedStillEnds ?? []), segment.id] },
      };
    return step;
  });
}

type ResizeStill = (segment: Segment, durationMs: number, newFile?: string) => Segment;

/** Commit the resized movie and revised picture history together. Publish the stacks to the
 * open editor only after the recording transaction succeeds, including whole-take Undo/Redo. */
export function withPictureResizes<T>(
  draftId: string,
  mutate: (tx: Tx, resizeStill: ResizeStill) => T,
): T {
  let active: UndoStacks | undefined;
  const result = db.transaction((tx) => {
    const repaired = bindRetainedVideoHolds(tx, draftId);
    let before: PersistedHistory | null | undefined = repaired?.history;
    let stored: UndoStacks | null = repaired?.stacks ?? null;
    active = repaired?.active;
    const result = mutate(tx, (segment, durationMs, newFile) => {
      if (durationMs === segment.durationMs && !newFile) return segment;
      // Active stacks can include a picture edit still waiting for its own row write. Only
      // advance the durable checkpoint from stacks that already described the persisted picture.
      if (before === undefined) {
        before = additionHistoryBefore(expoDb, draftId, 'persisted');
        stored = before;
        active = undoAdditionSnapshot(draftId);
      }
      const rebase = (stacks: UndoStacks): UndoStacks => ({
        past: rebaseStillStack(stacks.past, segment, durationMs),
        future: rebaseStillStack(stacks.future, segment, durationMs),
      });
      if (stored) stored = rebase(stored);
      if (active) active = rebase(active);
      return resize(tx, segment, durationMs, newFile);
    });
    if (before && stored) checkpointHistoryStacks(expoDb, tx, draftId, before, stored);
    return result;
  });
  if (active) acceptUndoAddition(draftId, active);
  return result;
}

function resize(tx: Tx, segment: Segment, durationMs: number, newFile?: string) {
  const changes = {
    durationMs,
    ...(newFile && { originalFilename: newFile }),
    ...(parseEdit(segment.editState) && {
      editedDurationMs: durationMs,
      editState: JSON.stringify({ ...JSON.parse(segment.editState!), endMs: durationMs }),
    }),
  };
  tx.update(segments).set(changes).where(eq(segments.id, segment.id)).run();
  if (newFile) noteHeldFiles(tx, [segment.originalFilename]);
  return { ...segment, ...changes };
}

export function applyNarratedStill(
  tx: Tx,
  picture: Segment[],
  prepared: Prepared,
  resizeStill: ResizeStill,
): Segment {
  const segment = picture.find((row) => row.id === prepared.segmentId);
  if (
    !segment ||
    !canNarrateStill(segment) ||
    voiceoverPictureSignature(picture) !== prepared.signature
  )
    throw changed();
  const prior = latestStillTake(tx, segment.draftId, segment.voiceoverLineage ?? segment.id);
  if (prior?.id !== prepared.prior?.id || prior?.trimEndMs !== prepared.prior?.trimEndMs)
    throw changed();
  return resizeStill(segment, prepared.durationMs, prepared.newFile);
}

/** Before retained holds were included in cut receipts, the live picture could be
 * shorter than its owning take. Recover the pictured window and its historical inverse
 * before a new edit has a chance to erase that evidence. */
function bindRetainedVideoHolds(tx: Tx, draftId: string) {
  const picture = tx.select().from(segments).where(eq(segments.draftId, draftId)).all();
  const structural = picture.filter((s) => parseEdit(s.editState)?.baseWindow);
  if (!structural.length && !picture.some((s) => s.holdEndMs)) return;
  const holds = videoHolds(tx, draftId);
  const baselines = picture.flatMap((row) => {
    const holdMs = legacyPictureHold(row, holds);
    return holdMs === undefined ? [] : [{ row, holdMs }];
  });
  const mismatches = structural.filter(
    (s) => (holds.owned.get(heldFrame(s)) ?? 0) > (s.holdEndMs ?? 0),
  );
  if (!baselines.length && !mismatches.length) return;
  // The legacy baseline is carried in edit_state, part of the picture Undo checkpoint.
  // Validate the stored stacks before writing it, then checkpoint the unchanged stacks with the edit.
  const history = additionHistoryBefore(expoDb, draftId, 'persisted');
  for (const { row, holdMs } of baselines) {
    tx.update(segments)
      .set({ editState: editWithPictureHold(row, holdMs) })
      .where(eq(segments.id, row.id))
      .run();
  }
  const session = undoAdditionSnapshot(draftId);
  const baselineRepair = {
    history,
    stacks: history && { past: history.past, future: history.future },
    active: session,
  };
  if (!mismatches.length) return baselineRepair;
  const priorPast = history?.past ?? session?.past ?? [];
  const past = [...priorPast];
  const takes = tx
    .select({ id: voiceoverTakes.id, anchor: voiceoverTakes.pictureAnchor })
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .all();
  let revisedHistory = false;
  for (const live of mismatches) {
    let piece: Segment = live;
    const cuts: { index: number; holdMs: number }[] = [];
    for (let i = past.length - 1; i >= 0; i--) {
      const step = past[i];
      if (step.kind !== 'added') continue;
      const split = step.splits?.find((s) => s.appliedIds?.includes(piece.id));
      const original = split?.before.rows.find((s) => sameHoldFrame(s, piece));
      if (!original) continue;
      if ((original.holdEndMs ?? 0) > (piece.holdEndMs ?? 0))
        cuts.unshift({ index: i, holdMs: piece.holdEndMs ?? 0 });
      piece = original;
    }
    // Without a retained receipt only a positive, still-visible portion identifies a
    // reviewed tail. A missing tail could also belong to an undone recording or trim.
    if (!cuts.length && live.holdEndMs) cuts.push({ index: -1, holdMs: live.holdEndMs });
    for (const cut of cuts) {
      const limits = new Map([
        [live.voiceoverLineage ?? live.id, [{ outMs: clipRender(live).outMs, holdMs: cut.holdMs }]],
      ]);
      const step = past[cut.index];
      const receipt = step?.kind === 'added' ? step.legacyAnchors : undefined;
      const holds = { ...receipt?.holds };
      let changed = false;
      for (const take of takes) {
        if (!take.anchor) continue;
        const changes = voiceoverHoldCuts(take.anchor, limits);
        if (!changes.length) continue;
        const next = replayVoiceoverHoldCuts(take.anchor, changes, false);
        holds[take.id] = [...(holds[take.id] ?? []), ...changes];
        take.anchor = next;
        tx.update(voiceoverTakes)
          .set({ pictureAnchor: next })
          .where(eq(voiceoverTakes.id, take.id))
          .run();
        changed = true;
      }
      if (step?.kind === 'added' && changed) {
        past[cut.index] = {
          ...step,
          legacyAnchors: { before: {}, after: EMPTY_VOICEOVER_ANCHOR, ...receipt, holds },
        };
        revisedHistory = true;
      }
    }
  }
  if (revisedHistory) {
    const stacks = history && { past, future: history.future };
    if (stacks) {
      const retained = trimAdditionHistory(expoDb, draftId, stacks);
      if (retained.past.length !== past.length || retained.future.length !== stacks.future.length)
        throw new Error('This narration change cannot retain the existing picture Undo history.');
    }
    const activeStep = (step: Step): Step => {
      if (step.kind !== 'added' || !step.splits?.length) return step;
      const changed = past.find(
        (candidate, i) =>
          candidate !== priorPast[i] &&
          candidate.kind === 'added' &&
          candidate.splits?.[0]?.rightId === step.splits?.[0]?.rightId,
      );
      return changed?.kind === 'added' ? { ...step, legacyAnchors: changed.legacyAnchors } : step;
    };
    return {
      history,
      stacks,
      active: session && {
        past: session.past.map(activeStep),
        future: session.future.map(activeStep),
      },
    };
  }
  if (baselines.length) return baselineRepair;
}

/** Each independent phrase may use this frame. A project cut can retain just the
 * beginning of the frozen interval even though the original mic file is longer. */
function videoHolds(tx: Tx, draftId: string) {
  const required = new Map<string, number>();
  const owned = new Map<string, number>();
  const recordedOwners = new Set<string>();
  for (const take of draftTakes(tx, draftId)) {
    for (const frame of narrationHoldFrames(take)) {
      const key = JSON.stringify([frame.lineage, frame.outMs]);
      // A correction may silence the whole owning take while its visible picture cut survives.
      if (frame.owner) recordedOwners.add(key);
      if (take.trimEndMs <= take.trimStartMs) continue;
      required.set(key, Math.max(required.get(key) ?? 0, frame.holdMs));
      if (frame.owner) owned.set(key, Math.max(owned.get(key) ?? 0, frame.holdMs));
    }
  }
  return { required, owned, recordedOwners };
}

const heldFrame = (s: Segment) => JSON.stringify([s.voiceoverLineage ?? s.id, clipRender(s).outMs]);

/** A pre-fix copy has no explicit picture baseline. With no Extend owner, any pictured
 * time beyond the last Across sample proves a picture hold. Earlier edited project copies
 * also identify their structural out-point, even when all the pictured time has audio. */
function legacyPictureHold(s: Segment, holds: ReturnType<typeof videoHolds>): number | undefined {
  if (!s.holdEndMs) return;
  const base = parseEdit(s.editState)?.baseWindow;
  if (base?.holdEndMs !== undefined) return;
  const key = heldFrame(s);
  const editedCopy = !s.voiceoverLineage && base?.endMs === clipRender(s).outMs;
  if (holds.recordedOwners.has(key)) return editedCopy ? 0 : undefined;
  if (editedCopy || s.holdEndMs > (holds.required.get(key) ?? 0)) return s.holdEndMs;
}

export function pictureHoldEdits(tx: Tx, before: Segment, after: Segment) {
  if (sameHoldFrame(before, after)) return {};
  const holds = videoHolds(tx, after.draftId);
  const changes: Partial<Pick<Segment, 'editState' | 'holdEndMs'>> = {};
  const holdMs = legacyPictureHold(before, holds);
  if (holdMs !== undefined && clipRender(before).file === clipRender(after).file) {
    const preserved = { ...before, editState: editWithPictureHold(before, holdMs) };
    changes.editState = segmentEditValue(preserved, after.editState);
  }
  changes.holdEndMs =
    Math.max(retainedPictureHold(after), holds.required.get(heldFrame(after)) ?? 0) || null;
  return changes;
}

/** A dormant row retains the picture's own hold. Replay adds the duration required by the
 * takes that still exist, even if recordings were removed while the row was absent. */
export function savedReplayRows(tx: Tx, draftId: string, rows: Segment[]): Segment[] {
  if (!rows.some((row) => row.holdEndMs)) return rows;
  const { required, owned } = videoHolds(tx, draftId);
  return rows.map((row) =>
    row.holdEndMs &&
    owned.has(heldFrame(row)) &&
    (required.get(heldFrame(row)) ?? 0) >= row.holdEndMs
      ? { ...row, holdEndMs: retainedPictureHold(row) || null }
      : row,
  );
}

/** Applied and dormant split rows can predate later narration. Preserve transferred picture-only
 * holds when there is no owner, and carry the live frame's length through an ordinary split. */
export function holdsForReplay(tx: Tx, draftId: string, liveSplitFrames: readonly Segment[]) {
  const splitFrames = new Map(liveSplitFrames.map((s) => [heldFrame(s), s.holdEndMs ?? 0]));
  const { required, owned } = videoHolds(tx, draftId);
  return (s: Segment) => {
    const key = heldFrame(s);
    const saved = owned.has(key) ? 0 : (splitFrames.get(key) ?? s.holdEndMs ?? 0);
    return Math.max(retainedPictureHold(s), required.get(key) ?? 0, saved) || null;
  };
}

/** Refresh the final frames whose owning microphone windows changed in this transaction. */
export function refreshVideoHolds(
  tx: Tx,
  draftId: string,
  takes: readonly AnchoredVoiceoverPart[],
) {
  const keys = new Set(
    takes.flatMap((t) => narrationHoldFrames(t).map((f) => JSON.stringify([f.lineage, f.outMs]))),
  );
  if (!keys.size) return;
  const { required } = videoHolds(tx, draftId);
  for (const s of tx.select().from(segments).where(eq(segments.draftId, draftId)).all()) {
    const key = heldFrame(s);
    if (!keys.has(key)) continue;
    const holdEndMs = Math.max(required.get(key) ?? 0, retainedPictureHold(s)) || null;
    if (s.holdEndMs !== holdEndMs)
      tx.update(segments).set({ holdEndMs }).where(eq(segments.id, s.id)).run();
  }
}

/** Restore the picture length required by the remaining active recordings. */
export function restoreNarratedPictureLength(
  tx: Tx,
  draftId: string,
  take: AnchoredVoiceoverPart,
  resizeStill: ResizeStill,
  affected: readonly AnchoredVoiceoverPart[] = [],
) {
  refreshVideoHolds(tx, draftId, [take, ...affected]);
  const lineage = narratedStillLineage(take.pictureAnchor);
  if (!lineage) return;
  const segment = tx
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .all()
    .find((s) => (s.voiceoverLineage ?? s.id) === lineage && canNarrateStill(s));
  if (!segment) return;
  const prior = latestStillTake(tx, draftId, lineage);
  const length = prior ? narratedStillMs(stillTailMs(prior)) : STILL_FALLBACK_MS;
  if (length !== segment.durationMs) resizeStill(segment, length);
}
