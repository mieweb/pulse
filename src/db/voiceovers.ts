import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import { MAX_VOICEOVER_RATE } from '@/core/media/voiceover-timing';
import type { TranscriptWord } from '@/core/types/transcription';
import {
  absolutize,
  deleteQuietly,
  persistVoiceoverRecording,
  toFileUri,
} from '@/utils/file-store';
import { parseCaptionEdit } from './captions';
import { db } from './client';
import { beginDraftMutation, dropHistoryFiles } from './drafts';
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

/** Remove one whole take, newest addition first, without mutating video or preceding takes. */
export async function undoVoiceoverTake(
  draftId: string,
): Promise<{ removed: VoiceoverTake; playheadMs: number } | null> {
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
    if (removed.replacedSequence != null && removed.replacedTrimEndMs != null) {
      tx.update(voiceoverTakes)
        .set({ trimEndMs: removed.replacedTrimEndMs })
        .where(
          and(
            eq(voiceoverTakes.draftId, draftId),
            eq(voiceoverTakes.sequence, removed.replacedSequence),
          ),
        )
        .run();
    }
    tx.delete(voiceoverTakes).where(eq(voiceoverTakes.id, removed.id)).run();
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
    return { removed, playheadMs: voiceoverUndoPosition(removed) };
  });
  if (result) await dropHistoryFiles([result.removed.filename]);
  return result;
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
  const edit = parseCaptionEdit(value);
  if (value !== null && !edit)
    throw new LibraryError('invalid_options', 'Invalid narration captions.');
  await beginDraftMutation(draftId);
  db.transaction((tx) => {
    const result = tx
      .update(voiceoverTakes)
      .set({ captionEdit: value })
      .where(
        and(
          eq(voiceoverTakes.id, takeId),
          eq(voiceoverTakes.draftId, draftId),
          edit ? eq(voiceoverTakes.filename, edit.file) : undefined,
          expectedPrior === undefined
            ? undefined
            : expectedPrior === null
              ? isNull(voiceoverTakes.captionEdit)
              : eq(voiceoverTakes.captionEdit, expectedPrior),
          activeTake(),
        ),
      )
      .run();
    if (!result.changes)
      throw new LibraryError(
        'invalid_options',
        'This narration changed. Reopen the transcript and select the word again.',
      );
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
  });
}
