import { eq } from 'drizzle-orm';
import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';

import { registerUndoWriter } from '@/core/undo-write-barrier';
import { registerUndoAdditionOwner } from '@/core/undo-additions';
import {
  draftWriteFailureVersion,
  flushDraftWrites,
  hasPendingDraftWrites,
  trackAtomicDraftWrite,
} from '@/features/editor/draft-writes';
import {
  createEditorHistory,
  type EditorHistoryStore,
} from '@/features/editor/editor-history-store';
import { hasRestorableClips, type AddedStep, type Step } from '@/features/editor/editor-history';
import { emptyHistory, type History } from '@/features/transcription/edit-history';
import {
  historyMediaPaths,
  assertHistoryOwnership,
  parsePersistedHistory,
  serializePersistedHistory,
  trimPersistedHistory,
  type PersistedHistory,
} from '@/db/persisted-history';
import { absolutize } from '@/utils/file-store';
import { dropClipJobs } from '@/features/transcription/clip-queue';

import { db, expoDb } from '@/db/client';
import {
  deleteSegmentWithUndo,
  dropHistoryFiles,
  dropTakenOut,
  releaseHistoryHold,
  restoreDeletedBeatWithUndo,
  restoreSegments,
  takeOutSegments,
  type TakenOutClips,
} from '@/db/drafts';
import { commitTitleCard, type TitleCardChoice, type TitleCardLayout } from '@/db/title-card';
import { replayCallout } from '@/db/callouts';
import { replayVoiceoverCaptionEdit, setCutAnchors } from '@/db/voiceovers';
import { drafts, segments, voiceoverTakes } from '@/db/schema';
import { liveDraftMediaPaths } from '@/db/media-refs';
import { checkpointForRows, historyCheckpoint, historyOwners } from '@/db/undo-history';
import { noteHeldFiles } from '@/db/held-files';
import { projectHistorySteps } from './projection-history';

type Failure = (direction: 'undo' | 'redo' | 'save', error: unknown) => void;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const sessions = new Map<string, ReturnType<typeof createSession>>();
const sizeOf = (path: string) => {
  const file = new File(absolutize(path));
  return file.exists ? file.size : null;
};

function read(draftId: string): PersistedHistory | null {
  const row = db
    .select({ value: drafts.undoHistory })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  return parsePersistedHistory(row?.value, draftId);
}

/** Used before automatic empty-draft cleanup; explicitly deleting a draft still deletes it. */
export function hasRetainedUndo(draftId: string): boolean {
  const active = sessions.get(draftId)?.store.getState();
  if (active?.keepEmptyOpen) return true;
  try {
    const stored = read(draftId);
    return stored ? hasRestorableClips(stored) : false;
  } catch {
    return true; // unreadable saved state is a recovery input, not permission to delete a draft
  }
}

function livePaths(draftId: string): Set<string> {
  return liveDraftMediaPaths(expoDb, draftId);
}

function trustedHistory(draftId: string, warn = false) {
  try {
    const saved = read(draftId);
    if (saved) assertHistoryOwnership(saved, draftId, historyOwners(expoDb));
    return saved;
  } catch (error) {
    // Untrusted recovery data never authorizes file cleanup.
    if (warn) console.warn('[undo] invalid saved checkpoint', error);
    return null;
  }
}

/** Synchronous: a failure also rolls back the caller's row changes. */
function replaceCheckpoint(
  tx: Tx,
  draftId: string,
  next: PersistedHistory | null,
  before = trustedHistory(draftId),
) {
  const retained = next ? historyMediaPaths(next) : new Set<string>();
  const removed = before
    ? [...historyMediaPaths(before)].filter((path) => !retained.has(path))
    : [];
  // A launch may already have cleared the original take-out's cleanup journal. Re-note evicted
  // files atomically, so a kill after this commit and before deletion is reclaimed next launch.
  if (removed.length) noteHeldFiles(tx, removed);
  tx.update(drafts)
    .set({
      undoHistory:
        next && (next.past.length || next.future.length) ? serializePersistedHistory(next) : null,
    })
    .where(eq(drafts.id, draftId))
    .run();
  return removed;
}

function createSession(draftId: string) {
  const saved = trustedHistory(draftId, true);
  const initial =
    saved?.checkpoint === historyCheckpoint(expoDb, draftId)
      ? trimPersistedHistory(saved, sizeOf, livePaths(draftId))
      : null;
  let previousPaths = saved ? historyMediaPaths(saved) : new Set<string>();
  const drops = new Set<TakenOutClips>();
  const failures = new Set<Failure>();
  let failureVersion = draftWriteFailureVersion(draftId);
  const needsReset = () => failureVersion !== draftWriteFailureVersion(draftId);
  let revision = 0;
  let written = -1;
  let work: Promise<void> | null = null;
  let retaining = false;
  let readers = 0;
  let closing = false;
  const report: Failure = (direction, error) => {
    if (!failures.size) console.warn(`[undo] ${direction} failed`, error);
    // Stacked screens share a toast surface. The most recently opened reader reports once.
    [...failures].at(-1)?.(direction, error);
  };

  const checkpoint = (history: History<Step>, tx?: Tx) => {
    const next = trimPersistedHistory(
      {
        version: 1,
        checkpoint: historyCheckpoint(expoDb, draftId),
        past: history.past,
        future: history.future,
      },
      sizeOf,
      livePaths(draftId),
    );
    if (tx) replaceCheckpoint(tx, draftId, next);
    else db.transaction((target) => replaceCheckpoint(target, draftId, next));
    return next;
  };
  const checkpointAddition = (
    history: History<Step>,
    tx: Tx,
    step: AddedStep,
    direction: 'past' | 'future',
  ) => {
    if (step.legacyAnchors)
      setCutAnchors(tx, draftId, step.legacyAnchors, direction === 'future' ? 'undo' : 'redo');
    const splits = step.splits ?? [];
    const includesStep = (stack: readonly Step[]) =>
      stack.some(
        (candidate) =>
          candidate.kind === 'added' &&
          splits.every((split) => candidate.splits?.some((item) => item.rightId === split.rightId)),
      );
    // Later ASR/cache results can enlarge replay data after the cut's initial preflight. A
    // structural Undo/Redo must not commit while silently evicting its reciprocal operation.
    const required = splits.length > 0 && includesStep(history[direction]);
    // A concurrent optimistic change has not landed yet. Invalidate the old checkpoint in the
    // row transaction, then checkpoint the final stacks once every queued change settles.
    if (hasPendingDraftWrites(draftId) || needsReset()) {
      if (required)
        throw new Error('Wait for the current edits to finish before undoing this cut.');
      replaceCheckpoint(tx, draftId, null);
    } else {
      const retained = checkpoint(history, tx);
      if (required && !includesStep(retained[direction])) {
        throw new Error(
          'This change is too large to keep Undo and Redo. The timeline was not changed.',
        );
      }
    }
  };

  const store: EditorHistoryStore = createEditorHistory({
    initial: initial
      ? { past: initial.past, future: initial.future, lastOp: null }
      : emptyHistory(),
    retainOnClose: true,
    additionsCommittedByStorage: true,
    replayTitleCard: (step, direction) =>
      commitTitleCard(draftId, { step, direction }, () => hasPendingDraftWrites(draftId)),
    replayCallout: (step, direction) =>
      replayCallout(draftId, step, direction, () => hasPendingDraftWrites(draftId)),
    replayNarrationCaption: (step, direction) =>
      replayVoiceoverCaptionEdit(draftId, step, direction, () => hasPendingDraftWrites(draftId)),
    flush: async () => {
      await flushDraftWrites();
      if (needsReset()) throw new Error('An edit could not be saved.');
    },
    takeOut: (ids, splits) => takeOutSegments(ids, splits, undefined, draftId),
    restore: (taken, splits) => restoreSegments(taken, undefined, draftId, splits),
    takeOutAndCheckpoint: async (ids, splits, next, step) => {
      const taken = await takeOutSegments(
        ids,
        splits,
        (tx, value) => {
          checkpointAddition(next(value), tx, step, 'future');
        },
        draftId,
      );
      if (taken) {
        const restored = new Set(splits.flatMap((s) => s.before.rows.map((r) => r.id)));
        dropClipJobs({
          segmentIds: taken.rows.filter((r) => !restored.has(r.id)).map((r) => r.id),
        });
      }
      return taken;
    },
    restoreAndCheckpoint: (taken, next, step) =>
      restoreSegments(
        taken,
        (tx, splits) => {
          checkpointAddition(next(splits), tx, step, 'past');
        },
        draftId,
        step.splits,
      ),
    drop: async (taken) => {
      drops.add(taken);
    },
    failed: report,
  });

  const flush = (): Promise<void> => {
    if (work) return work;
    work = (async () => {
      // record() precedes the edit setter within the same event. Let that setter enqueue first.
      await Promise.resolve();
      while (written !== revision) {
        await store.settled();
        await flushDraftWrites();
        if (needsReset()) {
          failureVersion = draftWriteFailureVersion(draftId);
          store.reset();
        }
        const at = revision;
        const state = store.getState();
        const next = checkpoint(state);
        if (
          !state.batchOpen &&
          (next.past.length !== state.past.length || next.future.length !== state.future.length)
        ) {
          retaining = true;
          try {
            store.retain({ past: next.past, future: next.future, lastOp: null });
          } finally {
            retaining = false;
          }
        }
        written = at;
        const oldPaths = previousPaths;
        previousPaths = historyMediaPaths(next);
        const removed = [...drops];
        drops.clear();
        for (const taken of removed) await dropTakenOut(taken);
        await dropHistoryFiles([...oldPaths].filter((path) => !previousPaths.has(path)));
      }
    })()
      .finally(() => {
        work = null;
      })
      .then(() => {
        if (closing) retire();
      });
    return work;
  };
  const unsubscribe = store.subscribe(() => {
    if (retaining) return;
    revision++;
    void flush().catch((error: unknown) => report('save', error));
  });
  const unregister = registerUndoWriter(flush);
  const unregisterAdditions = registerUndoAdditionOwner(draftId, {
    snapshot: store.getState,
    committed(history) {
      retaining = true;
      try {
        store.acceptAddition(history);
      } finally {
        retaining = false;
      }
      revision++;
      void flush().catch((error: unknown) => report('save', error));
    },
  });
  const retire = () => {
    const state = store.getState();
    if (work || readers || state.busy || state.batchOpen || sessions.get(draftId)?.store !== store)
      return;
    for (const step of [...state.past, ...state.future]) {
      if (step.kind !== 'added') continue;
      if (step.taken) releaseHistoryHold(step.taken);
      for (const split of step.splits ?? []) releaseHistoryHold(split.before);
    }
    unsubscribe();
    unregister();
    unregisterAdditions();
    sessions.delete(draftId);
  };
  return {
    store,
    canProject() {
      const state = store.getState();
      return !work && !retaining && !state.busy && !state.batchOpen;
    },
    projected(next: PersistedHistory | null) {
      retaining = true;
      try {
        store.retain({ past: next?.past ?? [], future: next?.future ?? [], lastOp: null });
        previousPaths = next ? historyMediaPaths(next) : new Set();
        for (const taken of drops) releaseHistoryHold(taken);
        drops.clear();
        written = revision;
      } finally {
        retaining = false;
      }
    },
    needsReset,
    changed() {
      revision++;
      void flush().catch((error: unknown) => report('save', error));
    },
    open(failed?: Failure) {
      readers++;
      closing = false;
      if (failed) failures.add(failed);
      store.open();
      // Checkpoint hydrated retention, including any stale/missing-media history discarded above.
      revision++;
      void flush().catch((error: unknown) => report('save', error));
      return () => {
        if (failed) failures.delete(failed);
        readers--;
        if (readers) return;
        closing = true;
        store.dispose();
        void flush().catch((error: unknown) => report('save', error));
      };
    },
  };
}

/** Keep replay and incoming shared edits out until the rows and history commit together,
 * even if the editor closes or this was the recorder's last clip. */
async function changeTimelineBeat(draftId: string, commit: () => Promise<void>): Promise<void> {
  const session = editorUndoSession(draftId);
  const { busy, batchOpen } = session.store.getState();
  if (busy || batchOpen) throw new Error('Wait for the current edit to finish and try again.');
  const key = randomUUID();
  const close = session.open();
  void session.store.beginBatch(key);
  try {
    await trackAtomicDraftWrite(draftId, (otherWritesPending) => {
      // A failed edit can be waiting for another draft to finish before it resets this
      // history. Reject before the cut commits so that reset cannot discard the only copy.
      if (otherWritesPending() || session.needsReset())
        throw new Error('Wait for the current edit to finish and try again.');
      return commit();
    });
  } finally {
    session.store.endBatch(key);
    close();
  }
}

export function saveTitleCard(
  draftId: string,
  choice: TitleCardChoice | null,
  layout?: TitleCardLayout,
  durationMs?: number,
  cutKey?: string,
): Promise<void> {
  return changeTimelineBeat(draftId, () =>
    commitTitleCard(draftId, { choice, layout, durationMs, cutKey }),
  );
}

export async function deleteTimelineClip(draftId: string, clipId: string): Promise<void> {
  await changeTimelineBeat(draftId, () => deleteSegmentWithUndo(draftId, clipId));
  dropClipJobs({ segmentIds: [clipId] });
}

export function restoreDeletedBeat(draftId: string, receiptId: string): Promise<void> {
  return changeTimelineBeat(draftId, () => restoreDeletedBeatWithUndo(draftId, receiptId));
}

/** Reopening during an asynchronous Undo reuses the same store until it commits. */
export function editorUndoSession(draftId: string) {
  let session = sessions.get(draftId);
  if (!session) {
    session = createSession(draftId);
    sessions.set(draftId, session);
  }
  return session;
}

/** A remote projection must never cross an optimistic edit or an in-flight Undo/Redo. */
export function canProjectEditor(draftId: string) {
  return !hasPendingDraftWrites(draftId) && (sessions.get(draftId)?.canProject() ?? true);
}

function projectionRows(draftId: string) {
  const draft = db
    .select({ captionY: drafts.captionY, titleCard: drafts.titleCard })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  const captionY = draft?.captionY ?? null;
  const clips = db
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(segments.order)
    .all();
  const takes = db
    .select({
      id: voiceoverTakes.id,
      filename: voiceoverTakes.filename,
      captionEdit: voiceoverTakes.captionEdit,
      pictureAnchor: voiceoverTakes.pictureAnchor,
    })
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(voiceoverTakes.id)
    .all();
  return {
    captionY,
    titleCard: draft?.titleCard ?? null,
    clips,
    takes,
    checkpoint: checkpointForRows(captionY, clips),
  };
}

/** Capture synchronously before replacing rows. An interrupted older checkpoint stays invalid. */
export function editorProjectionBaseline(draftId: string) {
  if (!canProjectEditor(draftId)) throw new Error('Wait for pending editor changes.');
  const saved = trustedHistory(draftId);
  const rows = saved && projectionRows(draftId);
  return { draftId, saved, rows };
}

/** Call inside the row transaction, then run the returned callback only after commit. */
export function checkpointEditorProjection(
  tx: Tx,
  draftId: string,
  before: ReturnType<typeof editorProjectionBaseline>,
  restoredClipId?: string,
) {
  if (before.draftId !== draftId || !canProjectEditor(draftId))
    throw new Error('Invalid editor projection.');
  const session = sessions.get(draftId);
  let next: PersistedHistory | null = null;
  const valid = before.rows && before.saved?.checkpoint === before.rows.checkpoint;
  if (valid || restoredClipId) {
    const after = projectionRows(draftId);
    // Our own Restore is a new addition. Rebase only the concurrent peer changes
    // so Undo of the restoration can still reach the earlier local deletion.
    const prior = restoredClipId
      ? { ...after, clips: after.clips.filter((row) => row.id !== restoredClipId) }
      : after;
    const project = before.rows && valid ? projectHistorySteps(before.rows, prior) : () => [];
    // Keep the original in-memory receipts. Their identities own transient file holds.
    const current = session?.store.getState() ?? before.saved;
    const past = project(current?.past ?? []);
    if (restoredClipId) past.push({ kind: 'added', ids: [restoredClipId], taken: null });
    next = trimPersistedHistory(
      {
        version: 1,
        checkpoint: after.checkpoint,
        past,
        future: restoredClipId ? [] : project(current?.future ?? []),
      },
      sizeOf,
      livePaths(draftId),
    );
    assertHistoryOwnership(next, draftId, historyOwners(expoDb));
  }
  const removed = replaceCheckpoint(tx, draftId, next, before.saved);
  return () => {
    session?.projected(next);
    if (removed.length) void dropHistoryFiles(removed);
  };
}
