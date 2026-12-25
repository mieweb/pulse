import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import { holdMediaPaths } from '@/core/media-holds';
import {
  captureVoiceoverAnchor,
  stillVoiceoverAnchor,
  videoVoiceoverAnchor,
  narratedStillStart,
  correctionSourceCut,
  replayVoiceoverHoldCuts,
  redoHoldWindows,
  type AnchoredVoiceoverPart,
  placeVoiceoverTakes,
} from '@/core/media/voiceover-placement';
import { MAX_VOICEOVER_RATE } from '@/core/media/voiceover-timing';
import type { LegacyCutAnchors, NarrationCaptionStep } from '@/core/types/editor-history';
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
import { voiceoverPictureSignature } from '@/utils/segment-window';
import { additionHistoryBefore, checkpointHistoryStacks } from './addition-history';
import { db, expoDb } from './client';
import { beginDraftMutation, dropHistoryFiles } from './drafts';
import { noteHeldFiles } from './held-files';
import { assertEditable, LibraryError } from './host-context';
import {
  applyNarratedStill,
  prepareNarratedStill,
  refreshVideoHolds,
  withPictureResizes,
  restoreNarratedPictureLength,
} from './still-narration';
import { drafts, segments, voiceoverTakes, type VoiceoverTake } from './schema';

// Fully replaced takes retain their source and transcript for Undo.
const activeTake = () => gt(voiceoverTakes.trimEndMs, voiceoverTakes.trimStartMs);

// Include pieces hidden by corrections. Undo can make them audible again.
const recordingPieces = (draftId: string, recordingId: string) =>
  and(eq(voiceoverTakes.draftId, draftId), eq(voiceoverTakes.recordingId, recordingId));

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
    .select({
      id: drafts.id,
      description: drafts.description,
      descriptionGenerated: drafts.descriptionGenerated,
      uploadStatus: drafts.uploadStatus,
      sourceAudioMuted: drafts.sourceAudioMuted,
      voiceoverMuted: drafts.voiceoverMuted,
      voiceoverLayout: drafts.voiceoverLayout,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

/** This derived preview measurement has its own picture key. It does not edit the draft or its history. */
export function rememberVoiceoverLayout(draftId: string, voiceoverLayout: string) {
  db.update(drafts).set({ voiceoverLayout }).where(eq(drafts.id, draftId)).run();
}

export type VoiceoverState = {
  voiceoverLayout?: string;
  takes: VoiceoverTake[];
  sourceMuted: boolean;
  voiceoverMuted: boolean;
};

/** The saved mix; temporary monitoring silence while recording never changes this state. */
export async function getVoiceover(draftId: string): Promise<VoiceoverState> {
  const draft = db.select().from(drafts).where(eq(drafts.id, draftId)).get();
  return {
    takes: voiceoverTakesQuery(draftId).all(),
    ...(draft?.voiceoverLayout ? { voiceoverLayout: draft.voiceoverLayout } : {}),
    sourceMuted: draft?.sourceAudioMuted ?? false,
    voiceoverMuted: draft?.voiceoverMuted ?? false,
  };
}

export type NewVoiceoverTake = {
  draftId: string;
  /** The portion of this recording over the held still sets that beat’s length. */
  stillSegmentId?: string;
  /** The starting video beat whose last frame may be held after its source ends. */
  extendVideoSegmentId?: string;
  cacheUri: string;
  startMs: number;
  recordStartMs: number;
  durationMs: number;
  trimStartMs?: number;
  trimEndMs?: number;
  replaceTakeId?: string;
  replaceSourceMs?: number;
  pictureSignature?: string;
  layout?: { starts: readonly number[]; totalMs: number };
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
  let still: Awaited<ReturnType<typeof prepareNarratedStill>> | undefined;
  try {
    if (input.stillSegmentId) {
      still = await prepareNarratedStill(
        draftId,
        input.stillSegmentId,
        { startMs, audibleMs: (trimEndMs - trimStartMs) / playbackRate, layout: input.layout },
        id,
        input.pictureSignature,
      );
    }
    filename = await persistVoiceoverRecording(cacheUri, draftId, id);
    // A Send or delete may have occurred while the media moved. Recheck before inserting.
    await beginDraftMutation(draftId);
    const saved = withPictureResizes(draftId, (tx, resizeStill) => {
      if (!tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, draftId)).get()) {
        throw new LibraryError('not_found', 'The draft no longer exists.');
      }
      const picture = tx
        .select()
        .from(segments)
        .where(eq(segments.draftId, draftId))
        .orderBy(asc(segments.order))
        .all();
      if (
        input.pictureSignature !== undefined &&
        voiceoverPictureSignature(picture) !== input.pictureSignature
      ) {
        throw new LibraryError(
          'invalid_options',
          'The picture changed during recording. Record this take again.',
        );
      }
      const previous = tx
        .select({ sequence: voiceoverTakes.sequence })
        .from(voiceoverTakes)
        .where(eq(voiceoverTakes.draftId, draftId))
        .orderBy(desc(voiceoverTakes.sequence))
        .get();
      const recording = { startMs, recordStartMs, durationMs, trimStartMs, playbackRate };
      const resized = still && applyNarratedStill(tx, picture, still, resizeStill);
      const video =
        input.extendVideoSegmentId && picture.find((s) => s.id === input.extendVideoSegmentId);
      if (input.extendVideoSegmentId && !video)
        throw new LibraryError('invalid_options', 'The video changed. Record this take again.');
      const pictureAnchor =
        resized && still
          ? stillVoiceoverAnchor(
              resized,
              still.stillStartMs,
              picture,
              input.layout,
              Math.min(startMs, recordStartMs),
            )
          : video
            ? videoVoiceoverAnchor({ ...recording, trimEndMs }, video, picture, input.layout)
            : captureVoiceoverAnchor(recording, picture, input.layout);
      let replacedTake: VoiceoverTake | undefined;
      let replacedSequence: number | null = null;
      let replacedTrimEndMs: number | null = null;
      const replaceTakeId = input.replaceTakeId ?? still?.prior?.id;
      if (replaceTakeId != null) {
        const target = tx
          .select()
          .from(voiceoverTakes)
          .where(
            and(
              eq(voiceoverTakes.draftId, draftId),
              eq(voiceoverTakes.id, replaceTakeId),
              activeTake(),
            ),
          )
          .get();
        if (!target)
          throw new LibraryError(
            'not_found',
            'The narration to correct is no longer available. Close the narration controls and record the correction again.',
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
            'The narration changed during recording. Close the narration controls and record the correction again.',
          );
        }
        // A previous mixed take keeps the words spoken over video when only its still is retaken.
        const previousHeldStart = narratedStillStart(target.pictureAnchor) ?? target.startMs;
        const cut =
          input.replaceSourceMs ??
          (still?.prior?.id === target.id
            ? target.trimStartMs +
              Math.max(0, previousHeldStart - target.startMs) * target.playbackRate
            : correctionSourceCut(target, { ...recording, pictureAnchor }));
        if (
          cut == null ||
          !Number.isFinite(cut) ||
          cut < target.trimStartMs ||
          cut >= target.trimEndMs
        ) {
          throw new LibraryError(
            'invalid_options',
            'The recording position is outside the selected narration.',
          );
        }
        replacedTake = target;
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
        name: null,
        pictureAnchor,
        startMs,
        recordStartMs,
        durationMs,
        trimStartMs,
        trimEndMs,
        playbackRate,
        muted: false,
        recordingId: null,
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
      // Across-beats recording uses the existing cut points. An Extend edit may resize the
      // picture and must then preserve the speech from every take still using that frame.
      if (video || resized)
        refreshVideoHolds(tx, draftId, replacedTake ? [take, replacedTake] : [take]);
      tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
      return take;
    });
    deleteQuietly(toFileUri(cacheUri));
    if (still?.newFile)
      await dropHistoryFiles([still.source]).catch((error) =>
        console.warn('[still] old movie cleanup', error),
      );
    return saved;
  } catch (error) {
    if (filename) deleteQuietly(absolutize(filename));
    if (still?.newFile) deleteQuietly(absolutize(still.newFile));
    throw error;
  }
}

type UndoneTake = { removed: VoiceoverTake; playheadMs: number };

export type VoiceoverRedo = UndoneTake & {
  /** A failed write can be retried. A stale branch consumes the receipt and returns null. */
  redo(): Promise<VoiceoverTake | null>;
  /** Drop an abandoned branch, checking the other owners of its audio before deleting it. */
  discard(): Promise<void>;
};

const correctionColumns = {
  id: voiceoverTakes.id,
  filename: voiceoverTakes.filename,
  sequence: voiceoverTakes.sequence,
  startMs: voiceoverTakes.startMs,
  recordStartMs: voiceoverTakes.recordStartMs,
  pictureAnchor: voiceoverTakes.pictureAnchor,
  playbackRate: voiceoverTakes.playbackRate,
  trimStartMs: voiceoverTakes.trimStartMs,
  trimEndMs: voiceoverTakes.trimEndMs,
  replacedSequence: voiceoverTakes.replacedSequence,
  replacedTrimEndMs: voiceoverTakes.replacedTrimEndMs,
};
type Correction = Pick<VoiceoverTake, keyof typeof correctionColumns>;
type CorrectionChange = { before: Correction; after: Correction };

function draftCorrections(tx: Tx, draftId: string): Correction[] {
  return tx
    .select(correctionColumns)
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(asc(voiceoverTakes.sequence))
    .all();
}

/**
 * Undo one recording as if its cut never happened. Later takes that cut it can now cut
 * its predecessor, if audible at their recording positions. A later take that already
 * cut that predecessor keeps its original source-clock boundary (even if speed changed).
 */
function withoutTake(removed: VoiceoverTake, rows: Correction[]): CorrectionChange[] {
  const parent = rows.find((row) => row.sequence === removed.replacedSequence);
  const later = rows.filter(
    (row) =>
      row.sequence > removed.sequence &&
      (row.replacedSequence === removed.sequence ||
        (parent && row.replacedSequence === parent.sequence)),
  );
  // A cut stores the previous end. Its applied end is the next cut's previous end
  // or the source's current end if this was its final cut.
  const siblingEnds = new Map<string, number>();
  if (parent) {
    let end = parent.trimEndMs;
    for (const row of [...later].reverse()) {
      if (row.replacedSequence !== parent.sequence) continue;
      siblingEnds.set(row.id, end);
      end = row.replacedTrimEndMs!;
    }
  }
  let restoredEnd = removed.replacedTrimEndMs;
  const changes: CorrectionChange[] = [];
  for (const before of later) {
    let replacedSequence: number | null = null;
    let replacedTrimEndMs: number | null = null;
    if (parent && restoredEnd != null) {
      // Rebase at the original press; input latency can put the recording’s audio start later.
      const cut = siblingEnds.get(before.id) ?? correctionSourceCut(parent, before);
      if (cut != null && cut >= parent.trimStartMs && cut < restoredEnd) {
        replacedSequence = parent.sequence;
        replacedTrimEndMs = restoredEnd;
        restoredEnd = cut;
      }
    }
    if (
      before.replacedSequence !== replacedSequence ||
      before.replacedTrimEndMs !== replacedTrimEndMs
    ) {
      changes.push({ before, after: { ...before, replacedSequence, replacedTrimEndMs } });
    }
  }
  // Guard the original predecessor even when another correction keeps its trim unchanged.
  if (parent && restoredEnd != null)
    changes.push({ before: parent, after: { ...parent, trimEndMs: restoredEnd } });
  return changes;
}

function writeCorrection(tx: Tx, row: Correction) {
  const { trimEndMs, replacedSequence, replacedTrimEndMs } = row;
  tx.update(voiceoverTakes)
    .set({ trimEndMs, replacedSequence, replacedTrimEndMs })
    .where(eq(voiceoverTakes.id, row.id))
    .run();
}

function sameCorrection(a: Correction, b: Correction): boolean {
  return (Object.keys(correctionColumns) as (keyof Correction)[]).every((key) => a[key] === b[key]);
}

function retainVoiceoverRedo(
  undo: UndoneTake,
  remaining: { id: string; holdWindows: string }[],
  changes: CorrectionChange[],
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
      const restored = withPictureResizes(draftId, (tx, resizeStill) => {
        const current = draftCorrections(tx, draftId);
        const windows = redoHoldWindows(removed);
        if (
          current.length !== remaining.length ||
          current.some(
            (row, i) =>
              row.id !== remaining[i].id || windows(row.pictureAnchor) !== remaining[i].holdWindows,
          ) ||
          !tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, draftId)).get() ||
          !relFileExists(filename)
        )
          return null;
        const byId = new Map(current.map((row) => [row.id, row]));
        if (changes.some(({ after }) => !sameCorrection(byId.get(after.id)!, after))) return null;
        for (const change of changes) writeCorrection(tx, change.before);
        // Another piece may have been muted or unmuted while this one was in Redo.
        const sibling = removed.recordingId
          ? tx
              .select({ muted: voiceoverTakes.muted })
              .from(voiceoverTakes)
              .where(recordingPieces(draftId, removed.recordingId))
              .get()
          : undefined;
        const take = sibling ? { ...removed, muted: sibling.muted } : removed;
        tx.insert(voiceoverTakes).values(take).run();
        restoreNarratedPictureLength(
          tx,
          draftId,
          removed,
          resizeStill,
          changes.flatMap((c) =>
            c.before.trimEndMs !== c.after.trimEndMs ? [c.before, c.after] : [],
          ),
        );
        tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
        return take;
      });
      // After commit the restored row protects the same immutable file.
      await discard();
      return restored;
    },
  };
}

/** Remove the selected visible take, or the newest recording when no target was supplied. */
export function undoVoiceoverTake(
  draftId: string,
  retainForRedo: true,
  takeId?: string,
): Promise<VoiceoverRedo | null>;
export function undoVoiceoverTake(draftId: string): Promise<UndoneTake | null>;
export async function undoVoiceoverTake(
  draftId: string,
  retainForRedo = false,
  takeId?: string,
): Promise<UndoneTake | VoiceoverRedo | null> {
  await beginDraftMutation(draftId);
  const result = withPictureResizes(draftId, (tx, resizeStill) => {
    const removed = tx
      .select()
      .from(voiceoverTakes)
      .where(
        and(
          eq(voiceoverTakes.draftId, draftId),
          takeId !== undefined ? and(eq(voiceoverTakes.id, takeId), activeTake()) : undefined,
        ),
      )
      .orderBy(desc(voiceoverTakes.sequence))
      .limit(1)
      .get();
    if (!removed) return null;
    const picture = tx
      .select()
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .orderBy(asc(segments.order))
      .all();
    const [placed] = placeVoiceoverTakes([removed], picture);
    const remaining = draftCorrections(tx, draftId).filter((row) => row.id !== removed.id);
    const changes = withoutTake(removed, remaining);
    for (const change of changes) writeCorrection(tx, change.after);
    tx.delete(voiceoverTakes).where(eq(voiceoverTakes.id, removed.id)).run();
    restoreNarratedPictureLength(
      tx,
      draftId,
      removed,
      resizeStill,
      changes.flatMap((c) => (c.before.trimEndMs !== c.after.trimEndMs ? [c.before, c.after] : [])),
    );
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
    if (retainForRedo) noteHeldFiles(tx, [removed.filename]);
    const windows = redoHoldWindows(removed);
    return {
      undo: { removed, playheadMs: placed?.parts[0]?.startMs ?? removed.startMs },
      remaining: retainForRedo
        ? remaining.map(({ id, pictureAnchor }) => ({ id, holdWindows: windows(pictureAnchor) }))
        : [],
      changes,
    };
  });
  if (!result) return null;
  if (retainForRedo) return retainVoiceoverRedo(result.undo, result.remaining, result.changes);
  await dropHistoryFiles([result.undo.removed.filename]);
  return result.undo;
}

function checkRate(rate: number) {
  if (!Number.isFinite(rate) || rate < 1 || rate > MAX_VOICEOVER_RATE) {
    throw new LibraryError(
      'invalid_options',
      'The narration playback speed is outside its supported range.',
    );
  }
}

/** The selected take owns its name and speed. Only the mute belongs to the whole recording. */
async function updateActiveTake(
  draftId: string,
  takeId: string,
  values:
    | Pick<VoiceoverTake, 'playbackRate'>
    | Pick<VoiceoverTake, 'name'>
    | Pick<VoiceoverTake, 'muted'>,
): Promise<void> {
  await beginDraftMutation(draftId);
  withPictureResizes(draftId, (tx, resizeStill) => {
    const where = and(
      eq(voiceoverTakes.draftId, draftId),
      eq(voiceoverTakes.id, takeId),
      activeTake(),
    );
    const before = tx
      .select({ ...correctionColumns, recordingId: voiceoverTakes.recordingId })
      .from(voiceoverTakes)
      .where(where)
      .get();
    if (!before) throw new LibraryError('not_found', 'The narration take is no longer available.');
    const target =
      'muted' in values && before.recordingId
        ? recordingPieces(draftId, before.recordingId)
        : where;
    tx.update(voiceoverTakes).set(values).where(target).run();
    if ('playbackRate' in values)
      restoreNarratedPictureLength(tx, draftId, { ...before, ...values }, resizeStill, [before]);
    tx.update(drafts).set({ lastModified: Date.now() }).where(eq(drafts.id, draftId)).run();
  });
}

/** All placed pieces of one recording share its mute. No other recording changes. */
export function setVoiceoverTakeMuted(
  draftId: string,
  takeId: string,
  muted: boolean,
): Promise<void> {
  return updateActiveTake(draftId, takeId, { muted });
}

/** A blank name restores the take's default sequence-based label. */
export function renameVoiceoverTake(draftId: string, takeId: string, name: string): Promise<void> {
  return updateActiveTake(draftId, takeId, { name: name.trim() || null });
}

/** Keep the source and source-clock transcript intact when changing playback speed. */
export async function setVoiceoverPlaybackRate(
  draftId: string,
  takeId: string,
  rate: number,
): Promise<void> {
  checkRate(rate);
  await updateActiveTake(draftId, takeId, { playbackRate: rate });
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

/** Change only the original takes that still match this picture edit's receipt. */
export function setCutAnchors(
  tx: Tx,
  draftId: string,
  anchors: LegacyCutAnchors,
  direction: 'apply' | 'undo' | 'redo',
): void {
  const changed: AnchoredVoiceoverPart[] = [];
  const ids = new Set([...Object.keys(anchors.before), ...Object.keys(anchors.holds ?? {})]);
  for (const id of ids) {
    const row = tx
      .select({ ...correctionColumns, draftId: voiceoverTakes.draftId })
      .from(voiceoverTakes)
      .where(eq(voiceoverTakes.id, id))
      .get();
    if (!row && direction !== 'apply') continue;
    if (!row || row.draftId !== draftId)
      throw new Error('Narration placement changed. The picture edit could not be applied.');
    const undo = direction === 'undo';
    const cuts = anchors.holds?.[id];
    let next = row.pictureAnchor;
    if (undo && cuts) next = replayVoiceoverHoldCuts(next, cuts, true);
    if (Object.prototype.hasOwnProperty.call(anchors.before, id)) {
      const before = anchors.before[id];
      if (next !== (undo ? anchors.after : before))
        throw new Error('Narration placement changed. The picture edit could not be applied.');
      next = undo ? before : anchors.after;
    }
    if (!undo && cuts) next = replayVoiceoverHoldCuts(next, cuts, false);
    tx.update(voiceoverTakes).set({ pictureAnchor: next }).where(eq(voiceoverTakes.id, id)).run();
    changed.push(row, { ...row, pictureAnchor: next });
  }
  // During apply, commitTimelineCuts is about to replace these rows with the reviewed windows.
  if (direction !== 'apply') refreshVideoHolds(tx, draftId, changed);
}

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
