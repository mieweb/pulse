import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import { holdMediaPaths } from '@/core/media-holds';
import { MAX_VOICEOVER_RATE } from '@/core/media/voiceover-timing';
import type { NarrationCaptionStep } from '@/core/types/editor-history';
import { acceptUndoAddition } from '@/core/undo-additions';
import type { TranscriptWord } from '@/core/types/transcription';
import {
  absolutize,
  deleteQuietly,
  persistVoiceoverRecording,
  relFileExists,
  toFileUri,
} from '@/utils/file-store';
import { parseCaptionEdit } from './captions';
import { additionHistoryBefore, checkpointHistoryStacks } from './addition-history';
import { db, expoDb } from './client';
import { beginDraftMutation, dropHistoryFiles } from './drafts';
import { noteHeldFiles } from './held-files';
import { assertEditable, LibraryError } from './host-context';
import { drafts, voiceoverTakes, type VoiceoverTake } from './schema';

// Fully replaced takes retain their source and transcript for Undo.
const activeTake = () => gt(voiceoverTakes.trimEndMs, voiceoverTakes.trimStartMs);

export async function getVoiceoverTake(takeId: string): Promise<VoiceoverTake | null> {
  return (
    db
      .select()
      .from(voiceoverTakes)
      .where(and(eq(voiceoverTakes.id, takeId), activeTake()))
      .get() ?? null
  );
}

export function voiceoverTakesQuery(draftId: string) {
  return db
    .select()
    .from(voiceoverTakes)
    .where(and(eq(voiceoverTakes.draftId, draftId), activeTake()))
    .orderBy(asc(voiceoverTakes.sequence));
}

export function voiceoverSettingsQuery(draftId: string) {
  return db
    .select({ sourceAudioMuted: drafts.sourceAudioMuted, voiceoverMuted: drafts.voiceoverMuted })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

export type VoiceoverState = {
  takes: VoiceoverTake[];
  sourceMuted: boolean;
  voiceoverMuted: boolean;
};

/** The saved mix; temporary monitoring silence while recording never changes this state. */
export async function getVoiceover(draftId: string): Promise<VoiceoverState> {
  const draft = db.select().from(drafts).where(eq(drafts.id, draftId)).get();
  return {
    takes: voiceoverTakesQuery(draftId).all(),
    sourceMuted: draft?.sourceAudioMuted ?? false,
    voiceoverMuted: draft?.voiceoverMuted ?? false,
  };
}

export type NewVoiceoverTake = {
  draftId: string;
  cacheUri: string;
  startMs: number;
  recordStartMs: number;
  durationMs: number;
  trimStartMs?: number;
  trimEndMs?: number;
  replaceTakeId?: string;
  /** Source window the narrator heard when Record was pressed, including for failed-save Retry. */
  replaceSnapshot?: Pick<VoiceoverTake, 'startMs' | 'trimStartMs' | 'trimEndMs' | 'playbackRate'>;
  playbackRate?: number;
};

/** Save one immutable source and one take. Failed storage leaves every earlier take intact. */
export async function addVoiceoverTake(input: NewVoiceoverTake): Promise<VoiceoverTake> {
  const { draftId, cacheUri, startMs, recordStartMs, durationMs } = input;
  const playbackRate = input.playbackRate ?? 1;
  checkRate(playbackRate);
  const trimStartMs = input.trimStartMs ?? 0;
  const trimEndMs = input.trimEndMs ?? durationMs;
  if (
    ![startMs, recordStartMs, durationMs, trimStartMs, trimEndMs].every(Number.isFinite) ||
    startMs < 0 ||
    recordStartMs < 0 ||
    durationMs <= 0 ||
    trimStartMs < 0 ||
    trimEndMs > durationMs ||
    trimEndMs <= trimStartMs
  ) {
    throw new LibraryError('invalid_options', 'The narration timing is invalid.');
  }
  await beginDraftMutation(draftId);
  const id = Crypto.randomUUID();
  let filename: string | undefined;
  try {
    filename = await persistVoiceoverRecording(cacheUri, draftId, id);
    // A Send or delete may have occurred while the media moved. Recheck before inserting.
    await beginDraftMutation(draftId);
    const saved = db.transaction((tx) => {
      if (!tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, draftId)).get()) {
        throw new LibraryError('not_found', 'The draft no longer exists.');
      }
      const previous = tx
        .select({ sequence: voiceoverTakes.sequence })
        .from(voiceoverTakes)
        .where(eq(voiceoverTakes.draftId, draftId))
        .orderBy(desc(voiceoverTakes.sequence))
        .get();
      let replacedSequence: number | null = null;
      let replacedTrimEndMs: number | null = null;
      if (input.replaceTakeId != null) {
        const target = tx
          .select()
          .from(voiceoverTakes)
          .where(
            and(
              eq(voiceoverTakes.draftId, draftId),
              eq(voiceoverTakes.id, input.replaceTakeId),
              activeTake(),
            ),
          )
          .get();
        if (!target)
          throw new LibraryError(
            'not_found',
            'The narration to correct is no longer available. Close Voiceover and record the correction again.',
          );
        const expected = input.replaceSnapshot;
        if (
          expected &&
          (target.startMs !== expected.startMs ||
            target.trimStartMs !== expected.trimStartMs ||
            target.trimEndMs !== expected.trimEndMs ||
            target.playbackRate !== expected.playbackRate)
        ) {
          throw new LibraryError(
            'invalid_options',
            'The narration changed during recording. Close Voiceover and record the correction again.',
          );
        }
        // At the original button press the microphone may not have delivered its first
        // sample yet. Correcting there replaces the whole retained source, even at 0 ms.
        const offset =
          recordStartMs === target.recordStartMs && recordStartMs < target.startMs
            ? 0
            : recordStartMs - target.startMs;
        const cut = target.trimStartMs + offset * target.playbackRate;
        if (cut < target.trimStartMs || cut >= target.trimEndMs) {
          throw new LibraryError(
            'invalid_options',
            'The recording position is outside the selected narration.',
          );
        }
        replacedSequence = target.sequence;
        replacedTrimEndMs = target.trimEndMs;
        tx.update(voiceoverTakes)
          .set({ trimEndMs: cut })
          .where(eq(voiceoverTakes.id, target.id))
          .run();
      }
      const take: VoiceoverTake = {
        id,
        draftId,
        filename: filename!,
        startMs,
        recordStartMs,
        durationMs,
        trimStartMs,
        trimEndMs,
        playbackRate,
        replacedSequence,
        replacedTrimEndMs,
        transcriptModel: null,
        transcriptStatus: null,
        transcriptWords: null,
        captionEdit: null,
        sequence: (previous?.sequence ?? 0) + 1,
        createdAt: Date.now(),
      };
      tx.insert(voiceoverTakes).values(take).run();
      tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
      return take;
    });
    deleteQuietly(toFileUri(cacheUri));
    return saved;
  } catch (error) {
    if (filename) deleteQuietly(absolutize(filename));
    throw error;
  }
}

/** Restore the removed take's recording position; legacy takes know only their audio start. */
export function voiceoverUndoPosition(
  removed: Pick<VoiceoverTake, 'startMs' | 'recordStartMs'>,
): number {
  return removed.recordStartMs ?? removed.startMs;
}

type UndoneTake = { removed: VoiceoverTake; playheadMs: number };

export type VoiceoverRedo = UndoneTake & {
  /** A failed write can be retried. A stale branch consumes the receipt and returns null. */
  redo(): Promise<VoiceoverTake | null>;
  /** Drop an abandoned branch, checking the other owners of its audio before deleting it. */
  discard(): Promise<void>;
};

function newestTakeId(tx: Tx, draftId: string): string | undefined {
  return tx
    .select({ id: voiceoverTakes.id })
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(desc(voiceoverTakes.sequence))
    .limit(1)
    .get()?.id;
}

const correctionWindow = {
  id: voiceoverTakes.id,
  filename: voiceoverTakes.filename,
  startMs: voiceoverTakes.startMs,
  playbackRate: voiceoverTakes.playbackRate,
  trimStartMs: voiceoverTakes.trimStartMs,
  trimEndMs: voiceoverTakes.trimEndMs,
};

type CorrectionWindow = Pick<VoiceoverTake, keyof typeof correctionWindow>;

function retainVoiceoverRedo(
  undo: UndoneTake,
  predecessor: string | undefined,
  cut: CorrectionWindow | undefined,
): VoiceoverRedo {
  const { removed } = undo;
  const { draftId, filename } = removed;
  let release: (() => void) | null = holdMediaPaths([filename]);
  const discard = async () => {
    if (!release) return;
    release();
    release = null;
    await dropHistoryFiles([filename]);
  };
  return {
    ...undo,
    discard,
    async redo() {
      if (!release) return null;
      await beginDraftMutation(draftId);
      if (!release) return null;
      const restored = db.transaction((tx) => {
        if (
          newestTakeId(tx, draftId) !== predecessor ||
          !tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, draftId)).get() ||
          !relFileExists(filename)
        )
          return false;
        if (removed.replacedSequence != null) {
          if (!cut || removed.replacedTrimEndMs == null) return false;
          // Restore only the affected trim. Text recognition and edits to the earlier take
          // may have finished after Undo and are independent of this correction.
          const result = tx
            .update(voiceoverTakes)
            .set({ trimEndMs: cut.trimEndMs })
            .where(
              and(
                eq(voiceoverTakes.draftId, draftId),
                eq(voiceoverTakes.id, cut.id),
                eq(voiceoverTakes.sequence, removed.replacedSequence),
                eq(voiceoverTakes.filename, cut.filename),
                eq(voiceoverTakes.startMs, cut.startMs),
                eq(voiceoverTakes.playbackRate, cut.playbackRate),
                eq(voiceoverTakes.trimStartMs, cut.trimStartMs),
                eq(voiceoverTakes.trimEndMs, removed.replacedTrimEndMs),
              ),
            )
            .run();
          if (!result.changes) return false;
        }
        tx.insert(voiceoverTakes).values(removed).run();
        tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
        return true;
      });
      // After commit the restored row protects the same immutable file.
      await discard();
      return restored ? removed : null;
    },
  };
}

/** Remove one whole take, newest addition first. The editor can retain it for session Redo. */
export function undoVoiceoverTake(
  draftId: string,
  retainForRedo: true,
): Promise<VoiceoverRedo | null>;
export function undoVoiceoverTake(draftId: string): Promise<UndoneTake | null>;
export async function undoVoiceoverTake(
  draftId: string,
  retainForRedo = false,
): Promise<UndoneTake | VoiceoverRedo | null> {
  await beginDraftMutation(draftId);
  const result = db.transaction((tx) => {
    const removed = tx
      .select()
      .from(voiceoverTakes)
      .where(eq(voiceoverTakes.draftId, draftId))
      .orderBy(desc(voiceoverTakes.sequence))
      .limit(1)
      .get();
    if (!removed) return null;
    let cut: CorrectionWindow | undefined;
    if (removed.replacedSequence != null && removed.replacedTrimEndMs != null) {
      const target = and(
        eq(voiceoverTakes.draftId, draftId),
        eq(voiceoverTakes.sequence, removed.replacedSequence),
      );
      if (retainForRedo) cut = tx.select(correctionWindow).from(voiceoverTakes).where(target).get();
      tx.update(voiceoverTakes).set({ trimEndMs: removed.replacedTrimEndMs }).where(target).run();
    }
    tx.delete(voiceoverTakes).where(eq(voiceoverTakes.id, removed.id)).run();
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
    if (retainForRedo) noteHeldFiles(tx, [removed.filename]);
    return {
      undo: { removed, playheadMs: voiceoverUndoPosition(removed) },
      predecessor: retainForRedo ? newestTakeId(tx, draftId) : undefined,
      cut,
    };
  });
  if (!result) return null;
  if (retainForRedo) return retainVoiceoverRedo(result.undo, result.predecessor, result.cut);
  await dropHistoryFiles([result.undo.removed.filename]);
  return result.undo;
}

export async function setAudioTrackMuted(
  draftId: string,
  track: 'source' | 'voiceover',
  muted: boolean,
): Promise<void> {
  assertEditable();
  const column = track === 'source' ? 'sourceAudioMuted' : 'voiceoverMuted';
  const current = db.select().from(drafts).where(eq(drafts.id, draftId)).get();
  if (!current) throw new LibraryError('not_found', 'The draft no longer exists.');
  if (current[column] === muted) return;
  await beginDraftMutation(draftId);
  db.update(drafts)
    .set({ [column]: muted, lastModified: Date.now() })
    .where(eq(drafts.id, draftId))
    .run();
}

function checkRate(rate: number) {
  if (!Number.isFinite(rate) || rate < 1 || rate > MAX_VOICEOVER_RATE) {
    throw new LibraryError(
      'invalid_options',
      'The narration playback speed is outside its supported range.',
    );
  }
}

/** Keep the source and source-clock transcript intact when changing playback speed. */
export async function setVoiceoverPlaybackRate(
  draftId: string,
  takeId: string,
  rate: number,
): Promise<void> {
  checkRate(rate);
  await beginDraftMutation(draftId);
  db.transaction((tx) => {
    const result = tx
      .update(voiceoverTakes)
      .set({ playbackRate: rate })
      .where(and(eq(voiceoverTakes.draftId, draftId), eq(voiceoverTakes.id, takeId), activeTake()))
      .run();
    if (!result.changes)
      throw new LibraryError('not_found', 'The narration take is no longer available.');
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
  });
}

/** Source-clock words remain valid across trim/fit. Updating an active row never resurrects a removed take. */
export async function saveVoiceoverTranscript(
  takeId: string,
  model: string,
  filename: string,
  words: TranscriptWord[] | null,
): Promise<void> {
  assertEditable();
  db.update(voiceoverTakes)
    .set({
      transcriptModel: model,
      transcriptStatus: words == null ? 'error' : 'done',
      transcriptWords: words == null ? null : JSON.stringify(words),
    })
    .where(and(eq(voiceoverTakes.id, takeId), eq(voiceoverTakes.filename, filename), activeTake()))
    .run();
}

export async function clearVoiceoverTranscriptFailures(
  takeIds: string[],
  model: string,
): Promise<void> {
  if (!takeIds.length) return;
  assertEditable();
  db.update(voiceoverTakes)
    .set({ transcriptModel: null, transcriptStatus: null, transcriptWords: null })
    .where(
      and(
        inArray(voiceoverTakes.id, takeIds),
        eq(voiceoverTakes.transcriptModel, model),
        eq(voiceoverTakes.transcriptStatus, 'error'),
        activeTake(),
      ),
    )
    .run();
}

export async function setVoiceoverCaptionEdit(
  draftId: string,
  takeId: string,
  value: string | null,
  expectedPrior?: string | null,
): Promise<void> {
  await beginDraftMutation(draftId);
  db.transaction((tx) => {
    if (!writeCaption(tx, draftId, takeId, value, expectedPrior)) throw changedCaption();
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const changedCaption = () =>
  new LibraryError(
    'invalid_options',
    'This narration changed. Reopen the transcript and select the word again.',
  );

function writeCaption(
  tx: Tx,
  draftId: string,
  takeId: string,
  value: string | null,
  expectedPrior?: string | null,
  expectedFile?: string,
): boolean {
  const edit = parseCaptionEdit(value);
  if (value !== null && !edit)
    throw new LibraryError('invalid_options', 'Invalid narration captions.');
  const result = tx
    .update(voiceoverTakes)
    .set({ captionEdit: value })
    .where(
      and(
        eq(voiceoverTakes.id, takeId),
        eq(voiceoverTakes.draftId, draftId),
        activeTake(),
        edit ? eq(voiceoverTakes.filename, edit.file) : undefined,
        expectedFile ? eq(voiceoverTakes.filename, expectedFile) : undefined,
        expectedPrior === undefined
          ? undefined
          : expectedPrior === null
            ? isNull(voiceoverTakes.captionEdit)
            : eq(voiceoverTakes.captionEdit, expectedPrior),
      ),
    )
    .run();
  if (result.changes)
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
  return result.changes > 0;
}

/** A Captions toolbar edit and its Undo entry succeed or fail together. */
export async function editVoiceoverCaptionWithUndo(
  draftId: string,
  takeId: string,
  value: string | null,
  expectedPrior: string | null,
  otherWritesPending?: () => boolean,
): Promise<void> {
  if (value === expectedPrior) return;
  const previous = parseCaptionEdit(expectedPrior);
  if (expectedPrior !== null && !previous) throw changedCaption();
  await beginDraftMutation(draftId);
  const committed = db.transaction((tx) => {
    const history = additionHistoryBefore(expoDb, draftId);
    if (!writeCaption(tx, draftId, takeId, value, expectedPrior, previous?.file))
      throw changedCaption();
    const step: NarrationCaptionStep = {
      kind: 'narrationCaption',
      takeId,
      before: expectedPrior,
      after: value,
    };
    return checkpointHistoryStacks(
      expoDb,
      tx,
      draftId,
      history,
      { past: [...(history?.past ?? []), step], future: [] },
      step,
      otherWritesPending?.(),
    );
  });
  acceptUndoAddition(draftId, committed.stacks);
  // Eviction of an unrelated step can free media. Its durable deletion journal covers a retry.
  if (committed.removed.length)
    await dropHistoryFiles(committed.removed).catch((error) =>
      console.warn('[undo] caption history cleanup', error),
    );
}

/** A deleted take or intervening word edit makes just this receipt obsolete. */
export async function replayVoiceoverCaptionEdit(
  draftId: string,
  step: NarrationCaptionStep,
  direction: 'undo' | 'redo',
  otherWritesPending?: () => boolean,
): Promise<void> {
  await beginDraftMutation(draftId);
  const committed = db.transaction((tx) => {
    const history = additionHistoryBefore(expoDb, draftId);
    const undoing = direction === 'undo';
    const from = undoing ? 'past' : 'future';
    const to = undoing ? 'future' : 'past';
    const top = history?.[from].at(-1);
    if (
      !history ||
      top?.kind !== 'narrationCaption' ||
      top.takeId !== step.takeId ||
      top.before !== step.before ||
      top.after !== step.after
    )
      throw new Error('The editor history changed. Try again.');
    const file = parseCaptionEdit(top.before ?? top.after)?.file;
    if (!file) throw changedCaption();
    const applied = writeCaption(
      tx,
      draftId,
      top.takeId,
      undoing ? top.before : top.after,
      undoing ? top.after : top.before,
      file,
    );
    const stacks = { past: history.past, future: history.future };
    stacks[from] = history[from].slice(0, -1);
    if (applied) stacks[to] = [...history[to], top];
    return checkpointHistoryStacks(
      expoDb,
      tx,
      draftId,
      history,
      stacks,
      applied ? top : undefined,
      otherWritesPending?.(),
    );
  });
  acceptUndoAddition(draftId, committed.stacks);
}
