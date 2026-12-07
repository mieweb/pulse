import { and, asc, desc, eq, gt } from 'drizzle-orm';

import {
  narratedStillLineage,
  narratedStillStart,
  narratedVideoEnd,
  videoHoldLength,
} from '@/core/media/voiceover-placement';
import { extendStillVideo } from '@/utils/video';
import {
  canNarrateStill,
  parseEdit,
  sameHoldFrame,
  clipRender,
  STILL_FALLBACK_MS,
  narratedStillMs,
  effMs,
  voiceoverPictureSignature,
} from '@/utils/segment-window';
import { db, expoDb } from './client';
import { historyCheckpoint } from './undo-history';
import { parsePersistedHistory } from './persisted-history';
import { noteHeldFiles } from './held-files';
import { LibraryError } from './host-context';
import { drafts, segments, voiceoverTakes, type Segment } from './schema';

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

function activeTakes(tx: Tx | typeof db, draftId: string) {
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
    .where(
      and(
        eq(voiceoverTakes.draftId, draftId),
        gt(voiceoverTakes.trimEndMs, voiceoverTakes.trimStartMs),
      ),
    )
    .orderBy(desc(voiceoverTakes.sequence))
    .all();
}

function latestStillTake(tx: Tx | typeof db, draftId: string, lineage: string) {
  return activeTakes(tx, draftId).find(
    (take) => narratedStillLineage(take.pictureAnchor) === lineage && stillTailMs(take) > 0,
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

/** Update the whole-picture out-point, retaining spatial edits, timed callouts and the stable lineage. */
function resize(tx: Tx, segment: Segment, durationMs: number, newFile?: string) {
  if (durationMs === segment.durationMs && !newFile) return segment;
  const checkpoint = tx
    .select({ value: drafts.undoHistory })
    .from(drafts)
    .where(eq(drafts.id, segment.draftId))
    .get()?.value;
  let history;
  try {
    history = parsePersistedHistory(checkpoint, segment.draftId);
  } catch {
    // An unreadable historical checkpoint does not prevent recording on the live picture.
  }
  const refreshHistory =
    history && history.checkpoint === historyCheckpoint(expoDb, segment.draftId);
  const changes = {
    durationMs,
    ...(newFile && { originalFilename: newFile }),
    ...(parseEdit(segment.editState) && {
      editedDurationMs: durationMs,
      editState: JSON.stringify({ ...JSON.parse(segment.editState!), endMs: durationMs }),
    }),
  };
  tx.update(segments).set(changes).where(eq(segments.id, segment.id)).run();
  // Narration has its own Undo lane. Preserve the matching picture-history checkpoint
  // across this resize, including a crash/reopen before the editor's next checkpoint.
  if (refreshHistory)
    tx.update(drafts)
      .set({
        undoHistory: JSON.stringify({
          ...history,
          checkpoint: historyCheckpoint(expoDb, segment.draftId),
        }),
      })
      .where(eq(drafts.id, segment.draftId))
      .run();
  if (newFile) noteHeldFiles(tx, [segment.originalFilename]);
  return { ...segment, ...changes };
}

export function applyNarratedStill(tx: Tx, picture: Segment[], prepared: Prepared): Segment {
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
  return resize(tx, segment, prepared.durationMs, prepared.newFile);
}

function activeVideoHold(tx: Tx, draftId: string, lineage: string, outMs: number) {
  // Each independent phrase can use the hold. Corrections trim their predecessor first.
  let holdMs = 0;
  for (const take of activeTakes(tx, draftId)) {
    const owner = narratedVideoEnd(take.pictureAnchor);
    if (owner?.lineage === lineage && owner.outMs === outMs)
      holdMs = Math.max(holdMs, videoHoldLength(take, owner.atMs));
  }
  return holdMs || null;
}

/** Trimming away a held frame removes its tail; restoring that source out-point restores its narration. */
export function holdAfterPictureEdit(tx: Tx, before: Segment, after: Segment) {
  if (sameHoldFrame(before, after)) return undefined;
  return activeVideoHold(
    tx,
    after.draftId,
    after.voiceoverLineage ?? after.id,
    clipRender(after).outMs,
  );
}

/** Restore the picture length required by the remaining active recordings. */
export function restoreNarratedPictureLength(tx: Tx, draftId: string, anchor: string | null) {
  const end = narratedVideoEnd(anchor);
  if (end) {
    const segment = tx
      .select()
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .all()
      .find(
        (s) => (s.voiceoverLineage ?? s.id) === end.lineage && clipRender(s).outMs === end.outMs,
      );
    if (!segment) return;
    const holdEndMs = activeVideoHold(tx, draftId, end.lineage, end.outMs);
    if (holdEndMs !== segment.holdEndMs)
      tx.update(segments).set({ holdEndMs }).where(eq(segments.id, segment.id)).run();
    return;
  }
  const lineage = narratedStillLineage(anchor);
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
  if (length !== segment.durationMs) resize(tx, segment, length);
}
