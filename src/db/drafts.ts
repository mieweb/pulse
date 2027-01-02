import { and, asc, count, desc, eq, inArray, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import {
  absolutize,
  copyRelFile,
  deleteDraftDir,
  deleteQuietly,
  deleteSegmentFile,
  editCoverRelPath,
  editedThumbRelPath,
  relFileExists,
  segmentFileDeletionPaths,
  thumbRelPath,
  voiceoverRelPath,
} from '@/utils/file-store';
import { type ClipAnchor, END, noteClipsAdded, resolveAnchor } from '@/core/clip-anchor';
import { CLOCK_TOLERANCE_MS, hookRangeError } from '@/core/tutor';
import { findRestorableDeletion } from '@/core/deleted-beat';
import { calloutsFromSegment, copyCallouts } from '@/core/media/callout';
import { readStabilizationGeometry } from '@/core/media/stabilization-follow';
import { waitForClipWrites } from '@/core/draft-write-barrier';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { acceptUndoAddition, type UndoStacks } from '@/core/undo-additions';
import type { AddedStep, LegacyCutAnchors, Step } from '@/core/types/editor-history';
import type { CaptionWord } from '@/core/types/transcription';
import { heldMediaPaths, holdMediaPaths, isMediaHeld } from '@/core/media-holds';
import {
  bakedAudioEdit,
  canonicalEdit,
  canStabilizeBeat,
  clipRender,
  editTimelineMs,
  editWithPictureHold,
  effMs,
  retainedBaseWindow,
  parseEdit,
  originalVoiceoverLineage,
  renderKey,
  resetSegmentEdit,
  segmentEditValue,
  splitSegmentAt,
  type ClipWindow,
  type ParsedEdit,
} from '@/utils/segment-window';
import { coverFailed, generateThumbnailFile, markCoverInFlight } from '@/utils/video';
import { cutSegmentAt } from '@/utils/transcript-cut';
import {
  compactCaptionWords,
  compactTranscriptWords,
  planTranscriptCut,
} from '@/utils/bulk-transcript-cut';
import {
  getCaptionY,
  isCaptionsOff,
  parseCaptionEdit,
  serializeCaptionEdit,
  setCaptionEdits,
  setCaptionsOff,
  setCaptionY,
} from './captions';
import { db, expoDb } from './client';
import { findLinkedProject } from './editor-link';
import {
  additionHistoryBefore,
  checkpointHistoryStacks,
  checkpointInsertedClips,
  trimAdditionHistory,
  type AdditionHistory,
} from './addition-history';
import { referencedMediaPaths } from './media-refs';
import { historyCheckpoint } from './undo-history';
import { bindOpenDraftForPlace, takeNativeReturn, type PairedDestination } from './destinations';
import {
  assertEditable,
  hostContextColumns,
  hostContextOf,
  libraryNewerSchema,
  LibraryError,
  type HostContext,
  type HostContextColumns,
} from './host-context';
import type { ClipTranscript, Draft, Segment } from './schema';
import {
  clipTranscripts,
  drafts,
  localSettings,
  segments,
  settings as settingsTable,
  uploadJobs,
  voiceoverTakes,
} from './schema';
import { noteHeldFiles } from './held-files';
import { legacyCaptionsOffRow } from './legacy-captions-off';
import {
  HISTORY_MAX_JSON_BYTES,
  parsePersistedHistory,
  requiredHistoryMediaPaths,
  serializePersistedHistory,
} from './persisted-history';
import { pictureHoldEdits, holdsForReplay, savedReplayRows } from './still-narration';
import { adoptMergedCaptionEditInTransaction } from './transcripts';
import { deleteSavedLink } from './secure-token';
import {
  cancelJobForChange,
  cancelJobForChangeInTransaction,
  parseParts,
  readJob,
  isLockedJobState,
  LOCKED_JOB_STATES,
  type JobChangeReason,
  type JobState,
} from './upload-jobs';

const now = sql`(unixepoch('subsec') * 1000)`;

/** A new clip for a draft; `thumbnail` is populated only when the camera/importer already
 * produced one, otherwise it's derived later from the first frame. A clip copied from another
 * draft (`copyClipsInto`) also brings its edit and captions. */
export type NewSegment = {
  id: string;
  /** For a retriable delivery, remember this id on this device even after Undo. */
  localReceiptKey?: string;
  title?: string | null;
  originalFilename: string;
  stillImage?: string | null;
  stabilizationSource?: string | null;
  stabilization?: string | null;
  holdEndMs?: number | null;
  durationMs: number;
  thumbnail?: string | null;
  editedFilename?: string | null;
  editedDurationMs?: number | null;
  editState?: string | null;
  captionEdit?: string | null;
  callouts?: string | null;
};

/** A draft list row's columns: its segment count, trim-aware duration, and cover clip. */
export const draftListFields = {
  id: drafts.id,
  name: drafts.name,
  lastModified: drafts.lastModified,
  // Persisted upload status, so a draft card can show its own upload state on the home screen.
  uploadStatus: drafts.uploadStatus,
  segmentCount: count(segments.id),
  // Effective duration = sum of each clip's edited duration (if edited) else its original.
  durationMs: sql<number>`coalesce(sum(coalesce(${segments.editedDurationMs}, ${segments.durationMs}) + coalesce(${segments.holdEndMs}, 0)), 0)`,
  // Cover frame: the first clip's persisted thumbnail (+ its effective file as a legacy fallback).
  firstSegmentFilename: sql<
    string | null
  >`(select coalesce(edited_filename, original_filename) from ${segments} where ${segments.draftId} = ${drafts.id} order by sort_order limit 1)`,
  firstSegmentThumbnail: sql<
    string | null
  >`(select thumbnail from ${segments} where ${segments.draftId} = ${drafts.id} order by sort_order limit 1)`,
  // Its edit as settings (none for a legacy baked file), so the fallback shows the edited frame.
  firstSegmentEditState: sql<
    string | null
  >`(select case when edited_filename is null then edit_state end from ${segments} where ${segments.draftId} = ${drafts.id} order by sort_order limit 1)`,
  // The place it was recorded for, if a link opened its recorder (see `drafts.contextServer`).
  // An unnamed draft is called by that place's label while the place's destination is in the
  // pool: read live from the pool by whoever shows it (`usePlaceLabels`), never stored here.
  contextServer: drafts.contextServer,
  contextRef: drafts.contextRef,
};

/** One row per draft with its segment count, trim-aware duration, and cover clip. */
export const draftListQuery = db
  .select({
    ...draftListFields,
    // Home loads an individual picture only when its row is mounted.
    hasTitleCard: sql<boolean>`${drafts.titleCard} is not null`.mapWith(Boolean),
  })
  .from(drafts)
  .leftJoin(segments, eq(segments.draftId, drafts.id))
  .groupBy(drafts.id)
  .orderBy(desc(drafts.lastModified));

/**
 * The drafts clips can be copied from into `draftId` ("From another Pulse"): every other draft
 * with a clip, newest first, as `draftListQuery` rows. `null`: every draft with a clip (a recorder
 * that hasn't made its draft yet). The library is the account's (one per namespace in the embed,
 * `setStorageRoots`), so this is the account's drafts.
 */
export function otherDraftsQuery(draftId: string | null) {
  return db
    .select(draftListFields)
    .from(drafts)
    .innerJoin(segments, eq(segments.draftId, drafts.id))
    .where(draftId ? ne(drafts.id, draftId) : undefined)
    .groupBy(drafts.id)
    .orderBy(desc(drafts.lastModified));
}

/**
 * A clip of another draft than `draftId` (any draft's, for `null`), or none: whether "From another
 * Pulse" has anything to offer. It stops at the first such clip, cheap enough to keep live while a
 * screen is open (it re-runs on every clip write); the full list (`otherDraftsQuery`) is read only
 * while its sheet shows.
 */
export function anotherDraftClipQuery(draftId: string | null) {
  return db
    .select({ id: segments.id })
    .from(segments)
    .where(draftId ? ne(segments.draftId, draftId) : undefined)
    .limit(1);
}

/**
 * What a draft is called where it's shown: its own name, else the label of the place it was
 * recorded for while that place's destination is in the pool (`placeLabel`), else "Untitled".
 * Uploads send only its own name (`getDraftName`).
 */
export function draftDisplayName(name: string | null, placeLabel: string | null): string {
  return name || placeLabel || 'Untitled';
}

/** Every draft's clips (what the editor's caches keep). */
export function allSegments() {
  return db.select().from(segments);
}

export function segmentsForDraft(draftId: string) {
  return db
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order));
}

/**
 * The draft's human-facing name (the title shown in the library / set via
 * `renameDraft`), or `undefined` when it was never named — so it drops straight
 * into an optional upload field without a `null` seam at the call site. Read
 * fresh at upload time (like the transcript) so a rename right before upload
 * wins over a value snapshotted at enqueue.
 */
export async function getDraftName(draftId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ name: drafts.name })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .limit(1);
  return row?.name ?? undefined;
}

/** The live draft row used by the editor for its heading and caption position. */
export function editorDraftQuery(draftId: string) {
  return db
    .select({
      id: drafts.id,
      lastModified: drafts.lastModified,
      name: drafts.name,
      tutorFormat: drafts.tutorFormat,
      uploadStatus: drafts.uploadStatus,
      contextServer: drafts.contextServer,
      contextRef: drafts.contextRef,
      contextLabel: drafts.contextLabel,
      captionY: drafts.captionY,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

export function draftDescriptionQuery(draftId: string, reader: Pick<typeof db, 'select'> = db) {
  return reader
    .select({
      id: drafts.id,
      description: drafts.description,
      descriptionGenerated: drafts.descriptionGenerated,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

export type ProjectDetailsChanges = {
  name?: string | null;
  description?: string;
  beatTitles?: readonly { segmentId: string; title: string }[];
};

/** Save only authored fields in one commit. Withdraw a waiting Send when its published fields change. */
export async function saveProjectDetails(
  draftId: string,
  changes: ProjectDetailsChanges,
): Promise<void> {
  assertEditable();
  const afterCommit = db.transaction((tx) => {
    const draft = tx
      .select({
        name: drafts.name,
        description: drafts.description,
        generated: drafts.descriptionGenerated,
      })
      .from(drafts)
      .where(eq(drafts.id, draftId))
      .get();
    if (!draft) throw new LibraryError('not_found', 'The draft no longer exists.');
    const name = changes.name === undefined ? draft.name : changes.name?.trim() || null;
    const description = changes.description?.trim();
    const rename = name !== draft.name;
    const describe =
      description !== undefined && (draft.generated || description !== draft.description);
    const titles = new Map(
      changes.beatTitles?.map(({ segmentId, title }) => [segmentId, title.trim() || null]),
    );
    for (const [id, title] of titles) {
      const beat = tx
        .select({ title: segments.title })
        .from(segments)
        .where(and(eq(segments.id, id), eq(segments.draftId, draftId)))
        .get();
      if (!beat) throw new LibraryError('not_found', 'The beat no longer exists.');
      if (beat.title === title) titles.delete(id);
    }
    if (!rename && !describe && !titles.size) return;
    const job = readUploadLock(draftId, tx);
    for (const [id, title] of titles) {
      tx.update(segments).set({ title }).where(eq(segments.id, id)).run();
    }
    tx.update(drafts)
      .set({
        ...(rename && { name }),
        ...(describe && { description, descriptionGenerated: false }),
        lastModified: now,
      })
      .where(eq(drafts.id, draftId))
      .run();
    if (job) {
      const parts = parseParts(readJob(tx, draftId)?.partsJson);
      // A new target can negotiate the frozen publication even after an earlier target chose legacy.
      if (rename || parts.some((p) => p.publication !== undefined)) {
        return cancelJobForChangeInTransaction(tx, draftId, 'edited');
      }
    }
  });
  afterCommit?.();
}

/** A beat's optional editorial title, independent of its badge and media. */
export function setBeatTitle(draftId: string, segmentId: string, title: string): Promise<void> {
  return saveProjectDetails(draftId, { beatTitles: [{ segmentId, title }] });
}

const trackingTooLarge =
  'These tracking details are too large to keep Undo and Redo. The beat is unchanged.';

export async function saveBeatTrackingDetails(
  draftId: string,
  beatId: string,
  expectedRecipe: string,
  recipe: string,
) {
  // Avoid writing a many-megabyte stamp even temporarily. The exact receipt
  // checks below also account for UTF-8, escaping, transcripts and other edits.
  if (recipe.length > HISTORY_MAX_JSON_BYTES) throw new Error(trackingTooLarge);
  await beginDraftMutation(draftId);
  await waitForClipWrites();
  await waitForUndoHistory();
  const captured = db.transaction((tx) => {
    readUploadLock(draftId, tx);
    const changed = tx
      .update(segments)
      .set({ stabilization: recipe })
      .where(
        and(
          eq(segments.id, beatId),
          eq(segments.draftId, draftId),
          eq(segments.stabilization, expectedRecipe),
        ),
      )
      .returning({ id: segments.id })
      .all();
    if (!changed.length)
      throw new Error('This beat changed. Reopen it before saving tracking details.');
    const history = additionHistoryBefore(expoDb, draftId);
    const staged = history && stageTrackingDetails(history, beatId, expectedRecipe, recipe);
    let undoHistory: string | undefined;
    if (staged?.captured.length) {
      const next = trimAdditionHistory(expoDb, draftId, staged.stacks);
      if (
        next.past.length !== staged.stacks.past.length ||
        next.future.length !== staged.stacks.future.length
      )
        throw new Error(trackingTooLarge);
      undoHistory = serializePersistedHistory(next);
    }
    tx.update(drafts).set({ lastModified: now, undoHistory }).where(eq(drafts.id, draftId)).run();
    assertTrackingRetained(tx, draftId, beatId, recipe, staged?.stacks);
    return staged?.captured;
  });
  // The open editor holds media by receipt identity. Publish the metadata only
  // after the row and both stacks commit, without replacing those receipts.
  for (const row of captured ?? []) row.stabilization = recipe;
}

// An undone replacement retains the original in both split.before and
// taken.replaced. A split can also retain the same beat in taken.rows.
function stageTrackingDetails(
  history: UndoStacks,
  beatId: string,
  expectedRecipe: string,
  recipe: string,
) {
  const captured: Segment[] = [];
  const update = (row: Segment) => {
    if (row.id !== beatId || row.stabilization !== expectedRecipe) return row;
    captured.push(row);
    return { ...row, stabilization: recipe };
  };
  const receipt = (taken: TakenOutClips) => ({
    ...taken,
    rows: taken.rows.map(update),
    replaced: taken.replaced?.map(update),
  });
  const rebase = (step: Step): Step =>
    step.kind === 'added'
      ? {
          ...step,
          taken: step.taken && receipt(step.taken),
          splits: step.splits?.map((s) => ({ ...s, before: receipt(s.before) })),
        }
      : step;
  return {
    captured,
    stacks: { past: history.past.map(rebase), future: history.future.map(rebase) },
  };
}

// A stamp can be added directly to an existing beat, or arrive with a fresh render.
function assertTrackingRetained(
  tx: Tx,
  draftId: string,
  beatId: string,
  recipe: string,
  history?: UndoStacks | null,
) {
  if (recipe.length > HISTORY_MAX_JSON_BYTES) throw new Error(trackingTooLarge);
  const base = JSON.parse(recipe);
  if (!base.trackingDetails) return;
  delete base.trackingDetails;
  const row = tx
    .select()
    .from(segments)
    .where(and(eq(segments.id, beatId), eq(segments.draftId, draftId)))
    .get();
  if (!row?.stabilizationSource) throw new Error('This beat is missing its stabilization source.');

  // Undoing the addition now needs a larger Redo receipt. An imported beat
  // can have no such step. A fresh replacement checked it during the swap.
  const owner = history?.past
    .slice()
    .reverse()
    .find(
      (step) => step.kind === 'added' && takenSegmentIds(step.ids, step.splits ?? []).has(beatId),
    );
  if (history && owner?.kind === 'added')
    assertUndoRetained(tx, draftId, history, owner, trackingTooLarge);

  // The next swap holds this stamped row twice in its reciprocal receipt.
  // Exercise that exact write with the current framing and no optional stamp.
  const preflight = pictureReplacement(
    draftId,
    { id: beatId, sourceKey: renderKey(row) },
    {
      id: Crypto.randomUUID(),
      originalFilename: row.stabilizationSource,
      stabilizationSource: row.stabilizationSource,
      stabilization: JSON.stringify(base),
    },
    { kind: 'checkCapacity' },
  );
  tx.run(sql`savepoint tracking_details_swap`);
  try {
    preflight(tx);
  } finally {
    tx.run(sql`rollback to savepoint tracking_details_swap`);
    tx.run(sql`release savepoint tracking_details_swap`);
  }
}

/** Every segment in the library — drives the global background transcription engine. */
// Mutations — each is a single-row write that autosaves the draft (§3).

/** The place a draft is recorded for: a link's server and `ref` (see `drafts.contextServer`). */
export type DraftContext = { server: string; ref: string };

// Keep the on-disk key so replies saved by earlier versions remain discoverable.
const REPLY_PREFIX = 'watchReply.';

/** Only the original's non-secret identity and playhead survive closing the player. */
export function playerReplyParent(draftId: string) {
  const position = db
    .select({ value: localSettings.value })
    .from(localSettings)
    .where(eq(localSettings.key, REPLY_PREFIX + draftId))
    .get()?.value;
  if (!position) return null;
  const separator = position.lastIndexOf('#');
  const ms = position.slice(separator + 1);
  if (separator <= 0 || !/^\d+$/.test(ms) || !Number.isSafeInteger(Number(ms))) return null;
  return { source: position.slice(0, separator), atMs: Number(ms) };
}

/** Only local drafts with footage are playable. The index never grants access to the original. */
export function playerReplies(source: string) {
  const prefix = source + '#';
  return db
    .select({
      id: drafts.id,
      name: drafts.name,
      position: localSettings.value,
      server: drafts.uploadServer,
      status: drafts.uploadStatus,
      artifact: drafts.uploadArtifactId,
    })
    .from(localSettings)
    .innerJoin(drafts, eq(localSettings.key, sql`${REPLY_PREFIX} || ${drafts.id}`))
    .where(
      and(
        sql`instr(${localSettings.value}, ${prefix}) = 1`,
        sql`exists (select 1 from ${segments} where ${segments.draftId} = ${drafts.id})`,
      ),
    )
    .orderBy(asc(drafts.lastModified))
    .all()
    .map(({ id, name, position, server, status, artifact }) => ({
      id,
      name,
      atMs: Number(position?.slice(prefix.length)),
      ...(status === 'uploaded' && artifact && server && source.startsWith(server + '/artifacts/')
        ? { publishedArtifactId: artifact }
        : {}),
    }))
    .filter(({ atMs }) => Number.isSafeInteger(atMs) && atMs >= 0);
}

/**
 * A new draft. Opened from a link that names a place, it is named with the link's `name` (or not
 * at all) and remembers that place (`context`). Recorded for a host's place (embedded), it stores
 * that place and its upload type (`hostContext`, `uploadType`, checked: `invalid_options`), and
 * `createdVia` says which shell made it.
 */
export async function createDraft(
  opts: {
    name?: string | null;
    description?: string | null;
    tutorFormat?: Draft['tutorFormat'];
    replyTo?: { source: string; atMs: number };
    context?: DraftContext | null;
    hostContext?: HostContext | null;
    uploadType?: unknown;
    createdVia?: 'app' | 'host';
  } = {},
): Promise<string> {
  assertEditable();
  const host = opts.hostContext ? hostContextColumns(opts.hostContext, opts.uploadType) : null;
  const id = Crypto.randomUUID();
  const values = {
    id,
    name: opts.name ?? null,
    ...(opts.tutorFormat && { tutorFormat: opts.tutorFormat }),
    description: opts.description?.trim() || null,
    contextServer: opts.context?.server ?? null,
    contextRef: opts.context?.ref ?? null,
    ...host,
    createdVia: opts.createdVia ?? 'app',
  };
  const { context, replyTo } = opts;
  if (context || replyTo) {
    db.transaction((tx) => {
      const nativeReturnUrl = context ? takeNativeReturn(tx, context) : null;
      tx.insert(drafts)
        .values({ ...values, nativeReturnUrl })
        .run();
      if (replyTo)
        tx.insert(localSettings)
          .values({
            key: REPLY_PREFIX + id,
            value: replyTo.source + '#' + replyTo.atMs,
          })
          .run();
    });
  } else {
    await db.insert(drafts).values(values);
  }
  return id;
}

/**
 * The host place a draft's columns hold, as the host handed it over (with its upload type and
 * `data`), and with `kind` and `id` taken from the key (`kind:id`) when it didn't spell them out:
 * what a flow that reopens the draft returns as its context. Null for a draft without one.
 */
export function draftHostContext(columns: {
  [K in keyof HostContextColumns]: HostContextColumns[K] | null;
}): (HostContext & { kind: string; id: string }) | null {
  const context = hostContextOf(columns);
  if (!context) return null;
  const colon = context.key.indexOf(':');
  return {
    ...context,
    kind: typeof context.kind === 'string' ? context.kind : context.key.slice(0, colon),
    id: typeof context.id === 'string' ? context.id : context.key.slice(colon + 1),
  };
}

/**
 * Move an unsent draft to another host place (Move to…): its context and upload type, checked as
 * at birth (`invalid_options`). Refused with `draft.locked` while it uploads, and with reason
 * `clock_bound` once the host confirmed its Send: the clock action that ran for it stays its own.
 */
export async function setDraftContext(
  draftId: string,
  context: HostContext,
  uploadType?: unknown,
): Promise<void> {
  assertEditable();
  const columns = hostContextColumns(context, uploadType);
  const jobState = readUploadLock(draftId);
  if (jobState) {
    // Checked before the job is taken out: a refused move leaves its Send queued.
    const row = db
      .select({ hostConfirmedAt: drafts.hostConfirmedAt })
      .from(drafts)
      .where(eq(drafts.id, draftId))
      .get();
    if (row?.hostConfirmedAt != null) throw clockBound(draftId);
    cancelJobForChange(draftId, 'edited');
  }
  db.transaction((tx) => {
    const row = tx
      .select({ hostConfirmedAt: drafts.hostConfirmedAt })
      .from(drafts)
      .where(eq(drafts.id, draftId))
      .get();
    if (!row) throw new LibraryError('not_found', `Draft ${draftId} doesn't exist.`);
    if (row.hostConfirmedAt != null) throw clockBound(draftId);
    tx.update(drafts)
      .set({ ...columns, lastModified: now })
      .where(eq(drafts.id, draftId))
      .run();
  });
}

function clockBound(draftId: string): LibraryError {
  return new LibraryError(
    'draft.locked',
    `Draft ${draftId} belongs to the clock action its Send confirmed.`,
    'clock_bound',
  );
}

/**
 * The draft a host's `record` for a place continues: the newest one recorded for that place
 * (`contextKey`) and upload type that hasn't been sent (no outbox job) and has a clip; an empty one
 * is about to be dropped by the recorder that made it. `null` when there's none.
 */
export async function findOpenHostDraft(
  contextKey: string,
  uploadTypeId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: drafts.id })
    .from(drafts)
    .where(
      and(
        eq(drafts.contextKey, contextKey),
        sql`json_extract(${drafts.uploadTypeJson}, '$.id') = ${uploadTypeId}`,
        sql`not exists (select 1 from ${uploadJobs} where ${uploadJobs.draftId} = ${drafts.id})`,
        sql`exists (select 1 from ${segments} where ${segments.draftId} = ${drafts.id})`,
      ),
    )
    .orderBy(desc(drafts.lastModified))
    .limit(1);
  return row?.id ?? null;
}

/**
 * The draft's place (null columns when it has none), its own name and whether it is uploading or
 * uploaded: live, for the export screen.
 */
export function draftPlaceQuery(draftId: string) {
  return db
    .select({
      server: drafts.contextServer,
      ref: drafts.contextRef,
      name: drafts.name,
      uploadStatus: drafts.uploadStatus,
      nativeReturnUrl: drafts.nativeReturnUrl,
      uploadedToOwnPlace: sql`coalesce(${drafts.uploadStatus} = 'uploaded'
        and ${drafts.uploadServer} = ${drafts.contextServer}
        and ${drafts.uploadRef} = ${drafts.contextRef}, 0)`.mapWith(Boolean),
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

/**
 * The draft a link for a place reopens: the newest one recorded for that place that hasn't been
 * uploaded (or started uploading) and has a clip — an empty one is about to be dropped by the
 * recorder that made it. A draft whose upload failed or was cancelled is unsent again, so the
 * place's next link comes back to it. `null` when there's none, and the link starts a new one.
 */
export async function findOpenDraftForContext(context: DraftContext): Promise<string | null> {
  return db.transaction((tx) => bindOpenDraftForPlace(tx, context));
}

/** Add a clip at the end of the draft, or at `anchor` (`insertSegments`). */
export async function addSegment(
  draftId: string,
  segment: NewSegment,
  anchor: ClipAnchor | (() => ClipAnchor) = END,
): Promise<void> {
  await insertSegments(draftId, anchor, [segment]);
}

/**
 * Add clips to a draft, contiguously and in the order given, at `anchor`: before a clip of this
 * draft, or at the end. An anchor whose clip has gone (deleted, or in another draft) means its
 * `next` clip, else the end, so a wait never loses a take or moves it elsewhere (`ClipAnchor`).
 * `anchor` may be a function: it is then read once the draft's earlier clip writes are done, just
 * before the transaction, so a cursor that moved meanwhile is followed. Returns the new clips' ids
 * in order, and tells `onClipsAdded` listeners once they're committed. `transcripts` (copied
 * clips' `clip_transcripts` rows, keyed by the new ids) go in with them.
 * An interior anchor freezes a source cut and render key: the original becomes the left half,
 * a new right half follows the inserted clips, and the event carries the original snapshot for
 * one compound undo. A continued batch uses that right half's boundary without splitting again.
 *
 * Everything is read-then-write, so it all runs inside one transaction: each badge number comes
 * from the draft's monotonic `lastClipNumber` counter (bumped by `k` and read back atomically;
 * never decremented, so deletes/renames can't cause reuse), and the new clips take the `k` slots
 * from the anchor's, the clips from there on moving up by `k` (holes after deletes are kept). The
 * unique (draftId, order) index is checked row by row, so those clips are parked on distinct
 * negatives first and then set to their old slot + k, as `reorderSegments` does. drizzle's
 * expo-sqlite transactions are synchronous (they commit when the callback returns), so the
 * callback awaits nothing and runs each statement with the sync `.all()` / `.get()` / `.run()`.
 */
export async function insertSegments(
  draftId: string,
  anchorOrGet: ClipAnchor | (() => ClipAnchor),
  newSegments: readonly NewSegment[],
  transcripts: readonly (typeof clipTranscripts.$inferInsert)[] = [],
): Promise<string[]> {
  if (newSegments.length === 0) return [];
  const split = await commitSegments(draftId, anchorOrGet, newSegments, transcripts);
  const segmentIds = newSegments.map((s) => s.id);
  if (!noteClipsAdded({ draftId, segmentIds, ...(split && { split }) }) && split) {
    await afterCommit('drop split original', () => dropTakenOut(split.before));
  }
  return segmentIds;
}

/** A project-local clipboard owns the files of the snapshot until replaced or dismissed. */
export async function copyBeat(draftId: string, segmentId: string) {
  await waitForClipWrites();
  const row = db
    .select()
    .from(segments)
    .where(and(eq(segments.draftId, draftId), eq(segments.id, segmentId)))
    .get();
  if (!row) throw new Error('The selected beat is no longer in this project.');
  const words = db
    .select()
    .from(clipTranscripts)
    .where(eq(clipTranscripts.segmentId, segmentId))
    .all();
  const paths = [...rowFiles(row), ...words.map((entry) => entry.file)];
  const release = holdMediaPaths(paths);
  return {
    draftId,
    dispose() {
      release();
      void dropHistoryFiles(paths);
    },
    async paste(anchor: ClipAnchor) {
      const finish = holdMediaPaths(paths);
      try {
        const id = Crypto.randomUUID();
        return await insertSegments(
          draftId,
          anchor,
          [
            {
              ...row,
              id,
              editState: row.holdEndMs ? editWithPictureHold(row, row.holdEndMs) : row.editState,
              callouts: copyCallouts(row, Crypto.randomUUID, undefined, id),
            },
          ],
          words.map((entry) => ({ ...entry, segmentId: id })),
        );
      } finally {
        finish();
      }
    },
  };
}

/**
 * Split a clip at a frozen interior playhead, keeping both halves adjacent and their source
 * unchanged. The caller owns the returned original snapshot until its history step is discarded
 * (`dropTakenOut`); record it directly rather than broadcasting a media-addition event.
 */
export async function splitSegment(draftId: string, anchor: ClipAnchor): Promise<SplitReceipt> {
  if (!('before' in anchor) || !anchor.split) {
    throw new Error('Choose a position inside the clip to split.');
  }
  return (await commitSegments(draftId, anchor, [], []))!;
}

/**
 * Remove speech inside one beat, retaining the source ranges on either side. Like a split, the
 * receipt reverses the entire operation in one Undo/Redo step without rewriting source media.
 */
export async function cutSegmentRange(
  draftId: string,
  cut: {
    clipId: string;
    sourceKey: string;
    startMs: number;
    endMs: number;
    rightId: string;
    fps: number;
  },
): Promise<SplitReceipt> {
  return (await commitSegments(
    draftId,
    {
      before: cut.clipId,
      split: {
        sourceMs: cut.startMs,
        sourceKey: cut.sourceKey,
        rightId: cut.rightId,
        offsetMs: 0,
      },
    },
    [],
    [],
    { endMs: cut.endMs, fps: cut.fps },
  ))!;
}

/** Frozen review input: a source/edit or transcript change invalidates the whole batch. */
export type ReviewedTranscript = {
  clipId: string;
  sourceKey: string;
  captionKey: string | null;
  transcript?: { model: string; file: string; words: string };
};

export type TranscriptCutRequest = ReviewedTranscript & {
  ranges: readonly ClipWindow[];
  fps: number;
};

/** Replacement captions in the beat's source-file time, including words outside its trim. */
export type BeatTranscriptEdit = ReviewedTranscript & { words: readonly CaptionWord[] };

function canonicalJson(text: string): string {
  const sort = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sort)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, child]) => [key, sort(child)]),
          )
        : value;
  return JSON.stringify(sort(JSON.parse(text)));
}

function reviewedBeat(tx: Tx, original: Segment | undefined, request: ReviewedTranscript) {
  if (
    !original ||
    renderKey(original) !== request.sourceKey ||
    original.captionEdit !== request.captionKey
  ) {
    throw new Error('A clip or its captions changed. Reopen the transcript to review it again.');
  }
  const transcripts = tx
    .select()
    .from(clipTranscripts)
    .where(eq(clipTranscripts.segmentId, original.id))
    .all();
  if (request.transcript) {
    const frozen = request.transcript;
    const current = transcripts.find((row) => row.model === frozen.model);
    let same = false;
    try {
      same =
        !!current &&
        current.status === 'done' &&
        current.file === frozen.file &&
        canonicalJson(current.words ?? '[]') === canonicalJson(frozen.words);
    } catch {
      /* malformed review inputs are not silently repaired */
    }
    if (!same) throw new Error('The transcript changed. Reopen it to review it again.');
  }
  return { original, transcripts };
}

/** Correct or hide caption words across reviewed beats in one text-only Undo step.
 * Even an empty edit takes precedence over a later recognition result. */
export async function editBeatTranscripts(
  draftId: string,
  sources: readonly BeatTranscriptEdit[],
  otherWritesPending?: () => boolean,
): Promise<void> {
  if (!sources.length || new Set(sources.map((source) => source.clipId)).size !== sources.length)
    throw new Error('Choose beats with a transcript to edit.');
  await beginClipMutation(draftId);
  const committed = db.transaction((tx) => {
    readUploadLock(draftId, tx);
    const draft = tx
      .select({ captionY: drafts.captionY })
      .from(drafts)
      .where(eq(drafts.id, draftId))
      .get();
    if (!draft) throw new Error('This project no longer exists.');
    const all = tx
      .select()
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .orderBy(asc(segments.order))
      .all();
    const byId = new Map(all.map((row) => [row.id, row]));
    const history = additionHistoryBefore(expoDb, draftId);
    const step: Step = {
      kind: 'state',
      snapshot: {
        order: all.map((row) => row.id),
        edits: Object.fromEntries(
          all.map((row) => [row.id, row.editedFilename ? null : canonicalEdit(row.editState)]),
        ),
        captions: Object.fromEntries(all.map((row) => [row.id, row.captionEdit])),
        captionY: draft.captionY,
      },
    };
    let changed = false;
    for (const source of sources) {
      const { original } = reviewedBeat(tx, byId.get(source.clipId), source);
      const { file } = clipRender(original);
      const edit = parseCaptionEdit(original.captionEdit);
      if (!(edit?.file === file && edit.words.length) && source.transcript?.file !== file)
        throw new Error('There is no reviewed transcript for this beat.');
      const value = serializeCaptionEdit(file, source.words);
      if (original.captionEdit === value) continue;
      tx.update(segments).set({ captionEdit: value }).where(eq(segments.id, original.id)).run();
      changed = true;
    }
    if (!changed) return null;
    tx.update(drafts).set({ lastModified: now }).where(eq(drafts.id, draftId)).run();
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
  if (!committed) return;
  acceptUndoAddition(draftId, committed.stacks);
  await afterCommit('drop invalidated undo media', () => dropHistoryFiles(committed.removed));
}

/**
 * Apply reviewed word/silence ranges across beats in one durable transaction and Undo step.
 * Every kept range gets its own clip identity and bound source window. A receipt also represents
 * a fully removed beat: its dormant rightId reserves the replay identity without a live row.
 */
export async function cutTranscriptRanges(
  draftId: string,
  requests: readonly TranscriptCutRequest[],
): Promise<{ ids: string[]; splits: SplitReceipt[]; removedMs: number }> {
  if (
    !requests.length ||
    requests.length > 500 ||
    new Set(requests.map((request) => request.clipId)).size !== requests.length ||
    requests.reduce((n, request) => n + request.ranges.length, 0) > 5000
  ) {
    throw new Error('Choose a valid set of transcript cuts.');
  }
  return commitTimelineCuts(draftId, (tx, all) => {
    const plans = new Map(
      requests.map((request) => {
        const { original, transcripts } = reviewedBeat(
          tx,
          all.find((row) => row.id === request.clipId),
          request,
        );
        const plan = planTranscriptCut(original, request.ranges, request.fps);
        if (!plan) throw new Error('Choose a cut at least one source frame long.');
        return [original.id, { transcripts, plan }] as const;
      }),
    );
    return { plans };
  });
}

/** A kept source window plays with the original clip's transforms and timeline speed. */
export type TimelineCutPlan = {
  plan: { kept: readonly (ClipWindow & { holdEndMs?: number })[]; removedMs: number };
  transcripts: ClipTranscript[];
  muteSource?: boolean;
};

type PrepareTimelineCuts = (
  tx: Tx,
  all: Segment[],
) => { plans: Map<string, TimelineCutPlan>; legacyAnchors?: LegacyCutAnchors };

export async function commitTimelineCuts(
  draftId: string,
  prepare: PrepareTimelineCuts,
  retentionError?: string,
) {
  await waitForClipWrites();
  await waitForUndoHistory();
  return writeTimelineCuts(draftId, prepare, {
    message: retentionError,
    preservePriorSteps: !!retentionError,
  });
}

/** Delete is a cut with no surviving ranges. The caller tracks this atomic write from the tap,
 * so waiting for the global write barrier here would wait on our own deletion. */
export async function deleteSegmentWithUndo(draftId: string, clipId: string): Promise<void> {
  await writeTimelineCuts(
    draftId,
    (tx, all) => {
      const clip = all.find((row) => row.id === clipId);
      if (!clip) throw new Error('This clip is no longer in the project.');
      const transcripts = tx
        .select()
        .from(clipTranscripts)
        .where(eq(clipTranscripts.segmentId, clipId))
        .all();
      return {
        plans: new Map([[clipId, { transcripts, plan: { kept: [], removedMs: effMs(clip) } }]]),
      };
    },
    {
      message: 'Pulse couldn’t keep this clip for Undo. The clip is still on the timeline.',
      preservePriorSteps: false,
    },
  );
}

/** Selective restore is a new addition. Keep the original deletion and the edits that followed
 * it so ordinary Undo can still walk back through them in order. The caller owns the write barrier. */
export async function restoreDeletedBeatWithUndo(
  draftId: string,
  receiptId: string,
): Promise<void> {
  assertEditable();
  const { notify, history, row } = db.transaction((tx) => {
    const job = readUploadLock(draftId, tx);
    const before = additionHistoryBefore(expoDb, draftId);
    const receipt = before && findRestorableDeletion(before.past, receiptId);
    if (!before || !receipt) throw new Error('This deletion is no longer available to restore.');
    const [row] = receipt.before.rows;
    if (
      receipt.before.draftId !== draftId ||
      row.draftId !== draftId ||
      tx.select({ id: segments.id }).from(segments).where(eq(segments.id, row.id)).get()
    )
      throw new Error('This beat has changed since it was deleted.');
    const index = before.past.findIndex(
      (step) => step.kind === 'added' && step.splits?.includes(receipt),
    );
    const deletion = before.past[index];
    const sources = requiredHistoryMediaPaths({ ...before, past: [deletion], future: [] });
    if ([...sources].some((path) => !relFileExists(path)))
      throw new Error('The deleted beat’s recording is missing.');
    const replayHold = holdsForReplay(tx, draftId, []);
    // Selective restore keeps later editorial choices, including a replacement hook.
    const newerHook =
      row.isHook &&
      tx
        .select({ id: segments.id })
        .from(segments)
        .where(and(eq(segments.draftId, draftId), eq(segments.isHook, true)))
        .get();
    putSegmentsBack(tx, {
      ...receipt.before,
      rows: [{ ...row, isHook: newerHook ? null : row.isHook, holdEndMs: replayHold(row) }],
    });
    tx.update(drafts).set({ lastModified: now }).where(eq(drafts.id, draftId)).run();
    const step: AddedStep = { kind: 'added', ids: [row.id], taken: null };
    // Retention evicts oldest first. Keeping the deletion also keeps the restore above it.
    const history = checkpointHistoryStacks(
      expoDb,
      tx,
      draftId,
      before,
      { past: [...before.past, step], future: [] },
      deletion,
    );
    assertUndoRetained(
      tx,
      draftId,
      history.stacks,
      step,
      'Pulse couldn’t keep Undo and Redo for this restore. The timeline is unchanged.',
      before.past.length - index,
    );
    const notify = job ? cancelJobForChangeInTransaction(tx, draftId, 'edited') : undefined;
    return { notify, history, row };
  });
  notify?.();
  acceptUndoAddition(draftId, history.stacks);
  if (!row.thumbnail && parseEdit(row.editState)?.baseWindow) queueSplitCovers([row.id]);
  await afterCommit('drop invalidated undo media', () => dropHistoryFiles(history.removed));
}

/** Replace reviewed beats and checkpoint their inverse in the same synchronous transaction. */
async function writeTimelineCuts(
  draftId: string,
  prepare: PrepareTimelineCuts,
  retention: { message?: string; preservePriorSteps: boolean },
): Promise<{ ids: string[]; splits: SplitReceipt[]; removedMs: number }> {
  assertEditable();
  const { notify, additionHistory, ...result } = db.transaction((tx) => {
    const job = readUploadLock(draftId, tx);
    const beforeHistory = additionHistoryBefore(expoDb, draftId);
    const draft = tx.select().from(drafts).where(eq(drafts.id, draftId)).get();
    if (!draft) throw new Error('This project no longer exists.');
    if (retention.message && draft.undoHistory && !beforeHistory)
      throw new Error(retention.message);
    const all = tx
      .select()
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .orderBy(asc(segments.order))
      .all();
    const order = all.map((row) => row.id);
    const originalsForReplay = savedReplayRows(tx, draftId, all);
    const { plans, legacyAnchors } = prepare(tx, all);
    const ids: string[] = [];
    const splits: SplitReceipt[] = [];
    const nextRows: Segment[] = [];
    let clipNumber = draft.lastClipNumber;
    let removedMs = 0;
    // All originals are validated before any row changes; an insert/checkpoint failure rolls back.
    tx.delete(segments)
      .where(and(eq(segments.draftId, draftId), inArray(segments.id, [...plans.keys()])))
      .run();
    for (const [index, original] of all.entries()) {
      const entry = plans.get(original.id);
      if (!entry) {
        nextRows.push(original);
        continue;
      }
      const { plan, transcripts } = entry;
      removedMs += plan.removedMs;
      const { file, ...settings } = clipRender(original);
      const rightId = Crypto.randomUUID();
      const appliedIds: string[] = [];
      const receipt: SplitReceipt = {
        before: { draftId, order, rows: [originalsForReplay[index]], transcripts },
        rightId,
        fullyRemoved: plan.kept.length === 0,
        appliedIds,
      };
      splits.push(receipt);
      noteHeldFiles(tx, takenFiles(receipt.before));
      for (const [i, { holdEndMs, ...window }] of plan.kept.entries()) {
        const id = i === 0 ? rightId : Crypto.randomUUID();
        appliedIds.push(id);
        const editState = canonicalEdit(
          JSON.stringify({
            ...settings,
            muted: entry.muteSource || settings.muted,
            startMs: window.startMs,
            endMs: window.endMs,
            baseWindow: retainedBaseWindow(original, window, holdEndMs),
          }),
        )!;
        const keptHoldMs =
          (holdEndMs ?? (window.endMs === settings.outMs ? original.holdEndMs : null)) || null;
        const kept: Segment = {
          ...original,
          isHook: i === 0 ? original.isHook : null,
          holdEndMs: keptHoldMs,
          id,
          voiceoverLineage: original.voiceoverLineage ?? original.id,
          originalFilename: file,
          durationMs: original.editedFilename
            ? (original.editedDurationMs ?? original.durationMs)
            : original.durationMs,
          thumbnail: null,
          editedFilename: null,
          editedDurationMs: editTimelineMs(editState),
          editState,
          callouts: copyCallouts(original, Crypto.randomUUID, { ...window, holdEndMs: keptHoldMs }),
          captionEdit: compactCaptionWords(original.captionEdit, file, window),
          label: i === 0 ? original.label : String(++clipNumber),
          order: 0,
        };
        ids.push(id);
        nextRows.push(kept);
        const copied = transcripts.map((row) => ({
          ...row,
          segmentId: id,
          words: row.file === file ? compactTranscriptWords(row.words, window) : row.words,
        }));
        // Rows are inserted below after their final dense order has been assigned.
        tx.insert(segments)
          .values({ ...kept, order: -nextRows.length - all.length })
          .run();
        if (copied.length) tx.insert(clipTranscripts).values(copied).run();
      }
    }
    // Park every surviving row before assigning the final order (the index is unique).
    tx.update(segments)
      .set({ order: sql`-${segments.order} - ${all.length + nextRows.length + 1}` })
      .where(and(eq(segments.draftId, draftId), sql`${segments.order} >= 0`))
      .run();
    nextRows.forEach((row, index) => {
      tx.update(segments).set({ order: index }).where(eq(segments.id, row.id)).run();
    });
    tx.update(drafts)
      .set({ lastClipNumber: clipNumber, lastModified: now })
      .where(eq(drafts.id, draftId))
      .run();
    const additionHistory = checkpointInsertedClips(
      expoDb,
      tx,
      draftId,
      beforeHistory,
      ids,
      splits,
      legacyAnchors,
    );
    assertCutHistoryRetained(
      tx,
      draftId,
      splits,
      retention.message,
      retention.preservePriorSteps ? beforeHistory?.past.length : undefined,
    );
    // A rejected cut leaves the queued Send intact. Notify its owner only after commit.
    const notify = job ? cancelJobForChangeInTransaction(tx, draftId, 'edited') : undefined;
    return { ids, splits, removedMs, additionHistory, notify };
  });
  notify?.();
  for (const split of result.splits) {
    invalidateEditWrites(split.before.rows.map((row) => row.id));
    hold(split.before);
  }
  queueSplitCovers(result.ids);
  acceptUndoAddition(draftId, additionHistory.stacks);
  await afterCommit('drop invalidated undo media', () => dropHistoryFiles(additionHistory.removed));
  return result;
}

type BeatPicture = Pick<
  NewSegment,
  'id' | 'originalFilename' | 'thumbnail' | 'stabilization' | 'stabilizationSource'
>;

/** Swap the picture in the same timeline slot. Both pictures share a source clock,
 * so trims, narration, captions and overlays retain their existing times. */
export async function replaceBeatPicture(
  draftId: string,
  target: { id: string; sourceKey: string },
  picture: BeatPicture,
  signal: AbortSignal,
) {
  await beginClipMutation(draftId);
  await waitForClipWrites();
  await waitForUndoHistory();
  const replace = pictureReplacement(draftId, target, picture, { kind: 'replace', signal });
  const history = db.transaction((tx) => {
    const result = replace(tx);
    if (picture.stabilization)
      assertTrackingRetained(tx, draftId, picture.id, picture.stabilization);
    return result;
  });
  invalidateEditWrites([target.id]);
  acceptUndoAddition(draftId, history.stacks);
  await afterCommit('drop invalidated undo media', () => dropHistoryFiles(history.removed));
}

function pictureReplacement(
  draftId: string,
  target: { id: string; sourceKey: string },
  picture: BeatPicture,
  operation: { kind: 'replace'; signal: AbortSignal } | { kind: 'checkCapacity' },
) {
  const checkingCapacity = operation.kind === 'checkCapacity';
  return (tx: Tx) => {
    readUploadLock(draftId, tx);
    const all = tx
      .select()
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .orderBy(asc(segments.order))
      .all();
    const row = all.find((r) => r.id === target.id);
    if (
      (!checkingCapacity && operation.signal.aborted) ||
      !row ||
      renderKey(row) !== target.sourceKey
    )
      throw new Error('The beat changed. Reopen stabilization and try again.');
    if (!checkingCapacity && !canStabilizeBeat(row))
      throw new Error('Stabilization is only available for video beats.');
    // Follow paths are stored on the retained source and projected at playback.
    // Saving diagnostics leaves that picture intact, even on older renders
    // where we lack the geometry needed to move a target to a new picture.
    if (!checkingCapacity && row.callouts && calloutsFromSegment(row).some((c) => c.follow)) {
      if (row.stabilization && !readStabilizationGeometry(row.stabilization))
        throw new Error(
          'Switch tracked spotlights to Stay fixed before changing this older stabilization.',
        );
      if (picture.stabilization && !readStabilizationGeometry(picture.stabilization))
        throw new Error('Recreate the stabilization preview to preserve tracked spotlights.');
    }
    // A capacity check runs inside the save transaction, before the editor
    // adopts its updated receipts. Use the checkpoint staged by that save.
    const before = additionHistoryBefore(
      expoDb,
      draftId,
      checkingCapacity ? 'persisted' : 'active',
    );
    const transcripts = tx
      .select()
      .from(clipTranscripts)
      .where(eq(clipTranscripts.segmentId, row.id))
      .all();
    const split: SplitReceipt = {
      before: {
        draftId,
        order: all.map((r) => r.id),
        rows: savedReplayRows(tx, draftId, [row]),
        transcripts,
      },
      rightId: picture.id,
      appliedIds: [picture.id],
      fullyRemoved: false,
    };
    noteHeldFiles(tx, takenFiles(split.before));
    const caption = parseCaptionEdit(row.captionEdit);
    tx.delete(segments).where(eq(segments.id, row.id)).run();
    tx.insert(segments)
      .values({
        ...row,
        ...picture,
        stabilization: picture.stabilization ?? null,
        stabilizationSource: picture.stabilizationSource ?? null,
        voiceoverLineage: row.voiceoverLineage ?? row.id,
        captionEdit:
          caption?.file === row.originalFilename
            ? JSON.stringify({ ...caption, file: picture.originalFilename })
            : row.captionEdit,
      })
      .run();
    if (transcripts.length)
      tx.insert(clipTranscripts)
        .values(
          transcripts.map((t) => ({
            ...t,
            segmentId: picture.id,
            file: t.file === row.originalFilename ? picture.originalFilename : t.file,
          })),
        )
        .run();
    tx.update(drafts).set({ lastModified: now }).where(eq(drafts.id, draftId)).run();
    const history = checkpointInsertedClips(expoDb, tx, draftId, before, [picture.id], [split]);
    assertCutHistoryRetained(
      tx,
      draftId,
      [split],
      checkingCapacity
        ? trackingTooLarge
        : 'This beat is too large to retain its stabilization undo.',
    );
    return history;
  };
}

/** Shared transaction for additions, standalone splits and bounded transcript cuts. */
async function commitSegments(
  draftId: string,
  anchorOrGet: ClipAnchor | (() => ClipAnchor),
  newSegments: readonly NewSegment[],
  transcripts: readonly (typeof clipTranscripts.$inferInsert)[],
  cut?: { endMs: number; fps: number },
): Promise<SplitReceipt | undefined> {
  await beginClipMutation(draftId);
  await waitForClipWrites();
  await waitForUndoHistory();
  const anchor = typeof anchorOrGet === 'function' ? anchorOrGet() : anchorOrGet;
  const k = newSegments.length;
  let additionHistory: AdditionHistory | undefined;
  const split = db.transaction((tx): SplitReceipt | undefined => {
    const beforeHistory = additionHistoryBefore(expoDb, draftId);
    let receipt: SplitReceipt | undefined;
    let halves: { left: Segment; right: Segment } | undefined;
    let at: { order: number; shift: boolean };
    if ('before' in anchor && anchor.split) {
      const point = anchor.split;
      const original = tx
        .select()
        .from(segments)
        .where(and(eq(segments.id, anchor.before), eq(segments.draftId, draftId)))
        .get();
      const right = tx.select().from(segments).where(eq(segments.id, point.rightId)).get();
      if (
        !original ||
        point.rightId === original.id ||
        newSegments.some((row) => row.id === original.id || row.id === point.rightId) ||
        (right && (right.draftId !== draftId || k === 0))
      ) {
        throw new Error('The clip at the insertion point changed. Choose the position again.');
      }
      if (right) {
        const leftBase = parseEdit(original.editState)?.baseWindow;
        const rightBase = parseEdit(right.editState)?.baseWindow;
        if (
          original.originalFilename !== right.originalFilename ||
          leftBase?.endMs !== point.sourceMs ||
          rightBase?.startMs !== point.sourceMs
        )
          throw new Error('The clip at the insertion point changed. Choose the position again.');
        // A batch or a run of takes uses the same structural boundary after the first insert.
        at = { order: right.order, shift: true };
      } else {
        if (renderKey(original) !== point.sourceKey) {
          throw new Error('The clip at the insertion point changed. Choose the position again.');
        }
        halves = cut
          ? cutSegmentAt(original, point.sourceMs, cut.endMs, point.rightId, cut.fps)
          : splitSegmentAt(original, point.sourceMs, point.rightId);
        for (const half of [halves.left, halves.right]) {
          const { inMs, outMs } = clipRender(half);
          half.callouts = copyCallouts(
            original,
            half.id === original.id ? null : Crypto.randomUUID,
            { startMs: inMs, endMs: outMs, holdEndMs: half.holdEndMs },
          );
        }
        const order = tx
          .select({ id: segments.id })
          .from(segments)
          .where(eq(segments.draftId, draftId))
          .orderBy(asc(segments.order))
          .all()
          .map((row) => row.id);
        const transcripts = tx
          .select()
          .from(clipTranscripts)
          .where(eq(clipTranscripts.segmentId, original.id))
          .all();
        receipt = {
          before: { draftId, order, rows: savedReplayRows(tx, draftId, [original]), transcripts },
          rightId: point.rightId,
          fullyRemoved: false,
          ...(k > 0 && { firstInsertedId: newSegments[0].id }),
        };
        at = { order: original.order + 1, shift: true };
      }
    } else {
      at = insertSlot(tx, draftId, anchor);
    }
    const addedCount = k + (halves ? 1 : 0);
    const [counter] = tx
      .update(drafts)
      .set({ lastClipNumber: sql`${drafts.lastClipNumber} + ${addedCount}`, lastModified: now })
      .where(eq(drafts.id, draftId))
      .returning({ clipNumber: drafts.lastClipNumber })
      .all();
    if (!counter) throw new Error(`insertSegments: draft ${draftId} not found`);

    if (at.shift) shiftFrom(tx, draftId, at.order, addedCount);

    const firstLabel = counter.clipNumber - addedCount + 1;
    if (halves) {
      tx.update(segments).set(halves.left).where(eq(segments.id, halves.left.id)).run();
      tx.insert(segments)
        .values({
          ...halves.right,
          isHook: null,
          thumbnail: null,
          order: at.order + k,
          label: String(firstLabel + k),
        })
        .run();
      const copied = receipt!.before.transcripts.map((row) => ({
        ...row,
        segmentId: receipt!.rightId,
      }));
      if (copied.length > 0) tx.insert(clipTranscripts).values(copied).run();
      noteHeldFiles(tx, receipt!.before.rows.flatMap(rowFiles));
    }
    if (k > 0)
      tx.insert(segments)
        .values(
          newSegments.map((segment, i) => ({
            id: segment.id,
            // Even a paste of a split beat starts its own lineage, identified by its new ID.
            voiceoverLineage: null,
            addedAt: Date.now(),
            draftId,
            order: at.order + i,
            label: String(firstLabel + i),
            title: segment.title ?? null,
            originalFilename: segment.originalFilename,
            stabilization: segment.stabilization,
            stabilizationSource: segment.stabilizationSource,
            stillImage: segment.stillImage ?? null,
            holdEndMs: segment.holdEndMs ?? null,
            durationMs: segment.durationMs,
            thumbnail: segment.thumbnail ?? null,
            editedFilename: segment.editedFilename ?? null,
            editedDurationMs: segment.editedDurationMs ?? null,
            editState: segment.editState ?? null,
            callouts: segment.callouts ?? null,
            captionEdit: segment.captionEdit ?? null,
          })),
        )
        .run();
    if (transcripts.length > 0)
      tx.insert(clipTranscripts)
        .values([...transcripts])
        .run();
    if (receipt) noteHeldFiles(tx, takenFiles(receipt.before));
    if (k > 0 || receipt) {
      const history = checkpointInsertedClips(
        expoDb,
        tx,
        draftId,
        beforeHistory,
        newSegments.map((row) => row.id),
        receipt ? [receipt] : [],
      );
      additionHistory = history;
      // Later inserts can grow the same split's Redo even without a new receipt.
      if (history.splits?.length)
        assertCutHistoryRetained(
          tx,
          draftId,
          history.splits,
          cut ? undefined : 'This split is too large to keep Undo and Redo. The beat is unchanged.',
        );
      for (const row of newSegments) {
        if (row.stabilization)
          assertTrackingRetained(tx, draftId, row.id, row.stabilization, history.stacks);
        if (row.localReceiptKey) writeLocalReceipt(tx, { key: row.localReceiptKey, value: row.id });
      }
    }
    return receipt;
  });
  if (split) {
    // Direct saves may still be rendering covers outside the editor's write queue. The new
    // structural windows supersede those pre-split revisions, but only after this commit succeeds.
    invalidateEditWrites(split.before.rows.map((row) => row.id));
    hold(split.before);
    queueSplitCovers([split.rightId]);
  }
  if (additionHistory) {
    acceptUndoAddition(draftId, additionHistory.stacks);
    await afterCommit('drop invalidated undo media', () =>
      dropHistoryFiles(additionHistory!.removed),
    );
  }
  return split;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function writeLocalReceipt(tx: Tx, receipt: { key: string; value: string }) {
  tx.insert(localSettings)
    .values(receipt)
    .onConflictDoUpdate({ target: localSettings.key, set: { value: receipt.value } })
    .run();
}

/**
 * A cut promises durable Undo and Redo. Inspect the saved (possibly trimmed) applied stack,
 * then run the same Undo row mutation in a rolled-back savepoint: restoring original captions
 * also enlarges the checkpoint and replay receipt, which can exceed the budget only on Undo.
 */
function assertCutHistoryRetained(
  tx: Tx,
  draftId: string,
  splits: readonly SplitReceipt[],
  message = 'This cleanup is too large to keep Undo and Redo. Select fewer words or beats.',
  priorSteps = 0,
): void {
  const saved = tx
    .select({ value: drafts.undoHistory })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  const retained = parsePersistedHistory(saved?.value, draftId);
  const includesCuts = (step: Step) =>
    step.kind === 'added' &&
    splits.every((split) => step.splits?.some((candidate) => candidate.rightId === split.rightId));
  const step = retained?.past.find(includesCuts);
  if (!retained || retained.past.length <= priorSteps || !step || step.kind !== 'added')
    throw new Error(message);
  assertUndoRetained(tx, draftId, retained, step, message, priorSteps);
}

function assertUndoRetained(
  tx: Tx,
  draftId: string,
  retained: UndoStacks,
  step: AddedStep,
  message: string,
  priorSteps = 0,
): void {
  const tooLarge = () => new Error(message);
  tx.run(sql`savepoint transcript_cut_undo`);
  try {
    const taken = takeOutSegmentsInTransaction(tx, draftId, step.ids, step.splits ?? []);
    if (!taken) throw tooLarge();
    const redo = { ...step, taken };
    const undone = trimAdditionHistory(expoDb, draftId, {
      past: retained.past.filter((item) => item !== step),
      future: [...retained.future, redo],
    });
    if (undone.past.length < priorSteps || !undone.future.includes(redo)) throw tooLarge();
  } finally {
    // Keep the actual cut and its applied checkpoint; only the preflight rows are discarded.
    tx.run(sql`rollback to savepoint transcript_cut_undo`);
    tx.run(sql`release savepoint transcript_cut_undo`);
  }
}

/**
 * Move the draft's clips from slot `from` on up by `k`, in two passes (parked on distinct
 * negatives first) so the unique (draft, order) index never sees two rows on one slot.
 */
function shiftFrom(tx: Tx, draftId: string, from: number, k: number): void {
  tx.update(segments)
    .set({ order: sql`-${segments.order} - 1` })
    .where(sql`${segments.draftId} = ${draftId} and ${segments.order} >= ${from}`)
    .run();
  tx.update(segments)
    .set({ order: sql`-${segments.order} - 1 + ${k}` })
    .where(and(eq(segments.draftId, draftId), sql`${segments.order} < 0`))
    .run();
}

/** The slot of clip `id` in the draft, if it is there. */
function orderOf(tx: Tx, draftId: string, id: string): number | undefined {
  return tx
    .select({ order: segments.order })
    .from(segments)
    .where(and(eq(segments.id, id), eq(segments.draftId, draftId)))
    .get()?.order;
}

/**
 * The slot new clips take for `anchor` (`resolveAnchor`, the rule the recorder's cursor shows), and
 * whether the clips from that slot on must move up: the anchor clip's slot, else (it has gone) its
 * `next` clip's, else the end (max + 1, hole-tolerant after deletes).
 */
function insertSlot(
  tx: Tx,
  draftId: string,
  anchor: ClipAnchor,
): { order: number; shift: boolean } {
  const order = resolveAnchor(anchor, (id) => orderOf(tx, draftId, id));
  if (order !== undefined) return { order, shift: true };
  const [{ maxOrder }] = tx
    .select({ maxOrder: sql<number | null>`max(${segments.order})` })
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .all();
  return { order: (maxOrder ?? -1) + 1, shift: false };
}

/**
 * Whether a draft exists and can take a new clip: it isn't uploading, by its status or its outbox
 * job (see `assertNotUploading`).
 */
export async function draftTakesClips(draftId: string): Promise<boolean> {
  const [row] = await db
    .select({
      status: drafts.uploadStatus,
      jobState: sql<JobState | null>`(select ${uploadJobs.state} from ${uploadJobs} where ${uploadJobs.draftId} = ${drafts.id})`,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
  return (
    row != null &&
    row.status !== 'uploading' &&
    !(row.jobState != null && isLockedJobState(row.jobState))
  );
}

/** The draft's persisted upload status (null when unset / draft missing). */
export async function getDraftUploadStatus(draftId: string): Promise<Draft['uploadStatus']> {
  const [row] = await db
    .select({ status: drafts.uploadStatus })
    .from(drafts)
    .where(eq(drafts.id, draftId));
  return row?.status ?? null;
}

/**
 * A draft is LOCKED while it uploads: it goes up exactly as it was when Upload was tapped, and
 * cancelling is the only way back to editing. The UI never offers an edit on an uploading draft,
 * so this throwing is a backstop, not a user-reachable path.
 *
 * Two upload states, one per shell, read in one query (AD33): the Pulse app's `upload_status`
 * ('uploading' locks), and an embedded draft's outbox job, which locks while it prepares, uploads
 * or delivers and refuses with `draft.locked`. Changes to what is sent take a waiting job out
 * through `takeOutForChange` or the project details transaction.
 */
export async function assertNotUploading(draftId: string): Promise<void> {
  readUploadLock(draftId);
}

/** `assertNotUploading`, returning the state of the draft's outbox job (null: none). */
export function readUploadLock(
  draftId: string,
  reader: Pick<typeof db, 'select'> = db,
): JobState | null {
  const row = reader
    .select({
      status: drafts.uploadStatus,
      jobState: sql<JobState | null>`(select ${uploadJobs.state} from ${uploadJobs} where ${uploadJobs.draftId} = ${drafts.id})`,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  if (row?.status === 'uploading') {
    throw new Error(`Draft ${draftId} is uploading — cancel the upload to edit it`);
  }
  if (row?.jobState && isLockedJobState(row.jobState)) {
    throw new LibraryError(
      'draft.locked',
      `Draft ${draftId} is uploading (${row.jobState}): it goes up as it was at Send.`,
    );
  }
  return row?.jobState ?? null;
}

/**
 * Before an edit or delete changes the draft: refuse while it uploads (`assertNotUploading`), and
 * take a queued, paused or failed outbox job out (pulse-schema.md §3.3), so the job never sends
 * the cut from before the edit and the host's target is released. The next Send makes a new
 * clientKey. A deletion also checks that no live shared project owns the draft.
 */
function takeOutForChange(draftId: string, reason: JobChangeReason): void {
  const job = readUploadLock(draftId);
  if (reason === 'deleted' && findLinkedProject(draftId))
    throw new Error(
      'This draft is linked to a shared Pulse and cannot be deleted while sharing is active.',
    );
  if (job) cancelJobForChange(draftId, reason);
}

/**
 * Entry point of every clip mutation (add/delete/trim/reset/reorder): refuse while uploading.
 * The persisted merged export is deliberately left alone — the export screen compares its
 * signature with the clips on arrival, so edits that are undone (reorder back, reset a trim,
 * delete an added clip) reuse it, and anything still changed merges again.
 */
/**
 * Mark a just-recorded clip's cover as on its way, before its row goes in (`addSegment` with no
 * thumbnail), so its tile waits for `addSegmentCover` instead of extracting a frame itself.
 */
export function expectSegmentCover(originalFilename: string) {
  markCoverInFlight(absolutize(originalFilename));
}

/**
 * A just-recorded clip's cover, made after its row so the clip shows as soon as it's saved (see
 * the recorder). Written only onto a row still without a cover or an edit: an edit saved
 * meanwhile brought its own.
 */
export async function addSegmentCover(
  draftId: string,
  segmentId: string,
  originalFilename: string,
): Promise<void> {
  const video = absolutize(originalFilename);
  // Takes a revision like `saveEdit` and `resetEdit`: an edit or reset asked for while this cover
  // renders owns the clip's cover from then on. Its own revision-stamped file, as an edit's
  // cover, never the pristine path a reset writes, so dropping it can't take a reset's cover.
  const rev = coverRev();
  latestEditRev.set(segmentId, rev);
  const coverRel = editCoverRelPath(draftId, segmentId, rev);
  const ok = await generateThumbnailFile(video, absolutize(coverRel)).catch(() => false);
  const applied =
    ok &&
    latestEditRev.get(segmentId) === rev &&
    db
      .update(segments)
      .set({ thumbnail: coverRel })
      .where(
        and(eq(segments.id, segmentId), isNull(segments.thumbnail), isNull(segments.editState)),
      )
      .returning({ id: segments.id })
      .all().length > 0;
  if (applied) return;
  if (ok) deleteSegmentFile(coverRel);
  coverFailed(video);
}

export async function beginDraftMutation(draftId: string): Promise<void> {
  assertEditable();
  await takeOutForChange(draftId, 'edited');
}

const beginClipMutation = beginDraftMutation;

/** Whether a clip is still in the database (not deleted, nor its draft). */
export async function segmentExists(segmentId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: segments.id })
    .from(segments)
    .where(eq(segments.id, segmentId));
  return !!row;
}

/** The draft's persisted-export record (see `drafts.mergedSignature`), or null if no row. */
export async function getMergedExport(
  draftId: string,
): Promise<{ signature: string | null; durationMs: number | null } | null> {
  const [row] = await db
    .select({ signature: drafts.mergedSignature, durationMs: drafts.mergedDurationMs })
    .from(drafts)
    .where(eq(drafts.id, draftId));
  return row ?? null;
}

/** Record (or clear, with `null`) the content key of the draft's persisted export. */
export async function setMergedExport(
  draftId: string,
  merged: { signature: string; durationMs: number } | null,
): Promise<void> {
  // No `assertEditable`: Send merges and records the export, and a library a newer Pulse migrated
  // still sends (AD34). Edits clear it only after their own check.
  await db
    .update(drafts)
    .set({
      mergedSignature: merged?.signature ?? null,
      mergedDurationMs: merged?.durationMs ?? null,
    })
    .where(eq(drafts.id, draftId));
}

/**
 * Work that follows a change already committed: its files and the draft's `lastModified`. It
 * can't undo the change, so a failure here is logged rather than thrown; a caller that rejected
 * would report the clip as not deleted (or not reverted) when it already was.
 */
async function afterCommit(what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.warn(`[drafts] ${what}: cleanup after the change failed`, e);
  }
}

async function touchDraft(draftId: string): Promise<void> {
  await db.update(drafts).set({ lastModified: now }).where(eq(drafts.id, draftId));
}

/** Permanent removal without history. Timeline controls must use deleteSegmentWithUndo. */
export async function deleteSegment(segmentId: string): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) return;

  await beginClipMutation(seg.draftId);
  await db.delete(segments).where(eq(segments.id, segmentId));

  // The draft's timestamp on its own, so a file that won't delete can't leave Home's order stale.
  await afterCommit('delete clip', () => touchDraft(seg.draftId));
  await afterCommit('delete clip', () => deleteRowFiles(seg));
}

/**
 * The files a deleted segment row used: its clip, its legacy edited file and both covers. The row
 * must be gone first. A file another row still uses (rows can share a clip: a legacy duplicate, a
 * project import) or one held for a redo (`takeOutSegments`) stays.
 */
async function deleteRowFiles(seg: Segment, current?: Segment): Promise<void> {
  const kept = new Set(current ? rowFiles(current) : []);
  for (const rel of rowFiles(seg)) {
    if (!kept.has(rel)) deleteUnreferencedFile(rel);
  }
}

/** Every file a row points at or owns (the row's cover may not match either derived path, e.g. a
 * prior revision's thumb kept as a fallback after a failed regeneration). */
function rowFiles(seg: Segment): string[] {
  const files = [seg.originalFilename, thumbRelPath(seg.draftId, seg.id)];
  if (seg.editedFilename) files.push(seg.editedFilename, editedThumbRelPath(seg.editedFilename));
  if (seg.stabilizationSource) files.push(seg.stabilizationSource);
  if (seg.stillImage) files.push(seg.stillImage);
  if (seg.thumbnail) files.push(seg.thumbnail);
  const caption = parseCaptionEdit(seg.captionEdit);
  if (caption) files.push(caption.file);
  return [...new Set(files)];
}

/** An explicit cleanup candidate survives active work, with a precise retry after a restart. */
function deleteUnreferencedFile(rel: string): void {
  let referenced: Set<string>;
  try {
    referenced = referencedMediaPaths(expoDb);
  } catch {
    return;
  } // Unreadable recovery inputs never authorize deletion.
  if (referenced.has(rel)) return;
  const held = segmentFileDeletionPaths(rel).filter(isMediaHeld);
  if (held.length) db.transaction((tx) => noteHeldFiles(tx, held));
  if (isMediaHeld(rel)) return;
  // Keep the reference check and deletion synchronous so a newly committed reference cannot
  // land in an await gap. The same list protects live, derived, caption and saved-history files.
  deleteSegmentFile(rel, referenced);
}

/** Files of clips taken out and not yet put back or dropped, with how many take-outs hold each. */
const holding = new Map<TakenOutClips, () => void>();
function takenFiles(taken: TakenOutClips): string[] {
  return [
    ...new Set([
      ...[...taken.rows, ...(taken.replaced ?? [])].flatMap(rowFiles),
      ...taken.transcripts.map((r) => r.file),
    ]),
  ];
}
function hold(taken: TakenOutClips): void {
  if (holding.has(taken)) return;
  holding.set(taken, holdMediaPaths(takenFiles(taken)));
}
function release(taken: TakenOutClips): void {
  holding.get(taken)?.();
  holding.delete(taken);
}

/** Durable rows now protect these files; release only the editor session's transient hold. */
export function releaseHistoryHold(taken: TakenOutClips): void {
  release(taken);
}

/**
 * Clips taken out of a draft by the editor's undo of an addition, kept so a redo can put them
 * back (`restoreSegments`): the rows as they were, their transcripts, and the draft's order then.
 * Their files stay on disk until `dropTakenOut`. A split receipt also keeps the original row
 * before the insertion, so the entire split and insertion can be reversed in one transaction.
 */
export type TakenOutClips = {
  draftId: string;
  /** The draft's clip ids in order, before they were taken out. */
  order: string[];
  rows: Segment[];
  transcripts: ClipTranscript[];
  /** A compound undo restored these originals; redo replaces them with `rows` atomically. */
  replaced?: Segment[];
};

/** A clip split: the original row is retained so Undo rejoins both halves. */
export type SplitReceipt = {
  before: TakenOutClips;
  /** A hook promotion can also move a whole beat, without a split. */
  hook?: true;
  rightId: string;
  /** Present when adding media triggered the split; absent for a standalone split. */
  firstInsertedId?: string;
  /** True only when this operation intentionally left no range of the original clip. */
  fullyRemoved?: boolean;
  /** Bulk source ranges can have more than two rows; track each applied identity explicitly. */
  appliedIds?: string[];
};

/**
 * Take clips out of their draft (the undo of adding them), keeping their files: the rows go (the
 * draft reads as if they were never added), and what's needed to put them back is returned.
 * Split receipts also take out the generated halves and restore their unsplit originals in the
 * same commit. Clips already gone are skipped; null when none of them is left.
 */
export async function takeOutSegments(
  segmentIds: readonly string[],
  splits: readonly SplitReceipt[] = [],
  checkpoint?: (tx: Tx, taken: TakenOutClips | null) => void,
  expectedDraftId?: string,
): Promise<TakenOutClips | null> {
  const wanted = takenSegmentIds(segmentIds, splits);
  if (wanted.size === 0) return null;
  const found = await db
    .select({ id: segments.id, draftId: segments.draftId })
    .from(segments)
    .where(inArray(segments.id, [...wanted]));
  if (!found.length && !splits.length) return null;
  const draftId = expectedDraftId ?? found[0]?.draftId ?? splits[0].before.draftId;
  if (
    found.some((row) => row.draftId !== draftId) ||
    splits.some((split) => split.before.draftId !== draftId)
  ) {
    throw new Error('The clips to undo belong to different drafts.');
  }
  const restorable = restorableSplitReceipts(splits, new Set(found.map((row) => row.id)));
  if (!found.length && !restorable.length) return null;
  await beginClipMutation(draftId);
  const taken = db.transaction((tx) =>
    takeOutSegmentsInTransaction(tx, draftId, segmentIds, splits, checkpoint),
  );
  // Its files are kept for the redo, whatever else is deleted meanwhile.
  if (taken) {
    if (splits.length > 0) {
      invalidateEditWrites([...taken.rows, ...(taken.replaced ?? [])].map((row) => row.id));
    }
    hold(taken);
  }
  return taken;
}

function takenSegmentIds(segmentIds: readonly string[], splits: readonly SplitReceipt[]) {
  return new Set([
    ...segmentIds,
    ...splits.flatMap((split) => [
      split.rightId,
      ...(split.appliedIds ?? []),
      ...split.before.rows.map((row) => row.id),
    ]),
  ]);
}

function restorableSplitReceipts(
  splits: readonly SplitReceipt[],
  liveIds: ReadonlySet<string>,
): SplitReceipt[] {
  return splits.filter((split) => {
    const applied = split.appliedIds ?? [split.rightId, ...split.before.rows.map((row) => row.id)];
    if (split.fullyRemoved === true || applied.some((id) => liveIds.has(id))) return true;
    if (split.fullyRemoved === undefined) {
      throw new Error(
        'This older edit has no remaining clips. Its original media is retained for recovery.',
      );
    }
    return false;
  });
}

/** A bulk cut gives its first retained range a new id. A regular split keeps the original. */
function firstPieceId(split: SplitReceipt, originalId: string): string | undefined {
  return split.appliedIds ? split.appliedIds[0] : originalId;
}

/** Shared by real Undo and the cut's synchronous, rolled-back retention preflight. */
function takeOutSegmentsInTransaction(
  tx: Tx,
  draftId: string,
  segmentIds: readonly string[],
  splits: readonly SplitReceipt[],
  checkpoint?: (tx: Tx, taken: TakenOutClips | null) => void,
): TakenOutClips | null {
  const wanted = takenSegmentIds(segmentIds, splits);
  if (
    tx
      .select({ id: segments.id })
      .from(segments)
      .where(and(inArray(segments.id, [...wanted]), ne(segments.draftId, draftId)))
      .get()
  ) {
    throw new Error('The clips to undo belong to different drafts.');
  }
  const all = tx
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order))
    .all();
  const rows = all.filter((r) => wanted.has(r.id));
  const restorable = restorableSplitReceipts(splits, new Set(all.map((row) => row.id)));
  if (rows.length === 0 && !restorable.length) return null;
  const ids = rows.map((r) => r.id);
  const transcripts = tx
    .select()
    .from(clipTranscripts)
    .where(inArray(clipTranscripts.segmentId, ids))
    .all();
  if (ids.length) tx.delete(segments).where(inArray(segments.id, ids)).run();
  // Split + insert is one operation: put the unsplit originals back in the same commit that
  // takes the left/right halves and inserted clips out. The held rows retain the applied form.
  const generated = new Set([
    ...segmentIds,
    ...splits.flatMap((split) => [split.rightId, ...(split.appliedIds ?? [])]),
  ]);
  const originals = new Map<string, Segment>();
  const live = new Map(rows.map((row) => [row.id, row]));
  const splitIds = new Set(
    restorable
      .filter((split) => !split.appliedIds)
      .flatMap((split) => [split.rightId, ...split.before.rows.map((row) => row.id)]),
  );
  const replayHold = holdsForReplay(
    tx,
    draftId,
    rows.filter((row) => splitIds.has(row.id)),
  );
  for (const split of restorable) {
    // Several additions can be taken together when returning from the recorder. Keep the
    // earliest original of each clip, and never resurrect a half/object created by this group.
    const rows = split.before.rows
      .filter((row) => !generated.has(row.id) && !originals.has(row.id))
      .map((row) => {
        const pieceId = firstPieceId(split, row.id);
        const piece = pieceId && live.get(pieceId);
        return { ...row, title: piece ? piece.title : row.title, holdEndMs: replayHold(row) };
      });
    if (rows.length === 0) continue;
    putSegmentsBack(tx, { ...split.before, rows });
    for (const row of rows) originals.set(row.id, row);
  }
  tx.update(drafts).set({ lastModified: now }).where(eq(drafts.id, draftId)).run();
  // Noted on disk too: launch reclaims them only when no durable checkpoint retains them.
  // Covers of structural ranges are regenerable. Do not let background cover completion
  // enlarge the Redo receipt beyond the cut's preflight; Redo queues fresh range covers.
  const originalCovers = new Map(
    splits.flatMap((split) => split.before.rows.map((row) => [row.id, row.thumbnail] as const)),
  );
  const replayRows = rows.map((row) =>
    splits.length > 0 &&
    parseEdit(row.editState)?.baseWindow &&
    row.thumbnail !== originalCovers.get(row.id)
      ? { ...row, thumbnail: null }
      : row,
  );
  const taken: TakenOutClips = {
    draftId,
    order: all.map((r) => r.id),
    rows: savedReplayRows(tx, draftId, replayRows),
    transcripts,
  };
  if (splits.length > 0) {
    taken.replaced = [...originals.values()];
  }
  // Include omitted generated covers in the explicit cleanup journal, never a general sweep.
  noteHeldFiles(tx, [...takenFiles(taken), ...rows.flatMap(rowFiles)]);
  checkpoint?.(tx, taken);
  return taken;
}

/**
 * Put clips `takeOutSegments` took out back (the redo of adding them), with their labels, edits,
 * captions and transcripts: each where it was, after the clip it followed then (or before the one
 * it preceded) if that clip is still here, else at the end. Tells no clips-added listener: this
 * is the same addition again, not a new one. A draft that has gone takes nothing back, and its
 * files are no longer held (its folder went with it).
 */
export async function restoreSegments(
  taken: TakenOutClips,
  checkpoint?: (tx: Tx, splits: readonly SplitReceipt[]) => void,
  expectedDraftId?: string,
  splits: readonly SplitReceipt[] = [],
): Promise<void> {
  const { draftId } = taken;
  if (
    (expectedDraftId !== undefined && draftId !== expectedDraftId) ||
    [...taken.rows, ...(taken.replaced ?? [])].some((row) => row.draftId !== draftId)
  ) {
    throw new Error('The clips to redo belong to different drafts.');
  }
  if (taken.rows.length === 0 && !taken.replaced?.length) return;
  const replayIds = [...taken.rows, ...(taken.replaced ?? [])].map((row) => row.id);
  const foreign = await db
    .select({ id: segments.id })
    .from(segments)
    .where(and(inArray(segments.id, replayIds), ne(segments.draftId, draftId)))
    .limit(1);
  if (foreign.length) throw new Error('The clips to redo belong to different drafts.');
  await beginClipMutation(draftId);
  const committedSplits = db.transaction((tx) => {
    if (
      tx
        .select({ id: segments.id })
        .from(segments)
        .where(and(inArray(segments.id, replayIds), ne(segments.draftId, draftId)))
        .get()
    ) {
      throw new Error('The clips to redo belong to different drafts.');
    }
    const draft = tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, draftId)).get();
    if (!draft) return;
    let rows = taken.rows;
    let replaySplits = splits;
    const liveSplitFrames: Segment[] = [];
    const replayRowIds = new Set(taken.rows.map((row) => row.id));
    if (taken.replaced?.length) {
      const titles = new Map<string, string | null>();
      for (const original of taken.replaced) {
        const current = tx
          .select()
          .from(segments)
          .where(and(eq(segments.id, original.id), eq(segments.draftId, draftId)))
          .get();
        if (
          !current ||
          // Narration changes the tail on its own Undo lane while this picture step is dormant.
          renderKey(current) !== renderKey({ ...original, holdEndMs: current.holdEndMs }) ||
          current.captionEdit !== original.captionEdit ||
          (current.callouts ?? null) !== (original.callouts ?? null)
        ) {
          throw new Error('The clip changed since Undo. The insertion could not be redone.');
        }
        titles.set(current.id, current.title);
        if (replayRowIds.has(original.id)) liveSplitFrames.push(current);
      }
      // Keep the current author's title even if the cut removes the entire beat or its first
      // piece was deleted. In that case only the next Undo checkpoint will contain the title.
      const pieceTitles = new Map(titles);
      replaySplits = splits.map((split) => ({
        ...split,
        before: {
          ...split.before,
          rows: split.before.rows.map((row) => {
            const title = titles.get(row.id);
            if (title === undefined) return row;
            const id = firstPieceId(split, row.id);
            if (id) pieceTitles.set(id, title);
            return { ...row, title };
          }),
        },
      }));
      rows = rows.map((row) => {
        const title = pieceTitles.get(row.id);
        return title === undefined ? row : { ...row, title };
      });
      tx.delete(segments)
        .where(
          and(
            eq(segments.draftId, draftId),
            inArray(
              segments.id,
              taken.replaced.map((r) => r.id),
            ),
          ),
        )
        .run();
    }
    const replayHold = holdsForReplay(tx, draftId, liveSplitFrames);
    putSegmentsBack(tx, {
      ...taken,
      rows: rows.map((row) => ({ ...row, holdEndMs: replayHold(row) })),
    });
    tx.update(drafts).set({ lastModified: now }).where(eq(drafts.id, draftId)).run();
    checkpoint?.(tx, replaySplits);
    return replaySplits;
  });
  // The session's media holds are keyed by each original receipt. Publish only the row updates
  // once the transaction (including its reciprocal Undo checkpoint) has actually committed.
  committedSplits?.forEach((split, index) => {
    splits[index].before.rows = split.before.rows;
  });
  if (taken.replaced?.length) invalidateEditWrites(taken.replaced.map((row) => row.id));
  // Its rows point at its files again, which keeps them; or nothing can put them back.
  release(taken);
  queueSplitCovers(
    taken.rows
      .filter((row) => row.thumbnail == null && parseEdit(row.editState)?.baseWindow)
      .map((row) => row.id),
  );
}

/** Restore rows and their transcripts inside a caller's existing synchronous transaction. */
function putSegmentsBack(tx: Tx, taken: TakenOutClips): void {
  const { draftId } = taken;
  const byId = new Map(taken.rows.map((row) => [row.id, row]));
  const present = new Set(
    tx
      .select({ id: segments.id })
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .all()
      .map((r) => r.id),
  );
  for (const [i, id] of taken.order.entries()) {
    const row = byId.get(id);
    if (!row || present.has(id)) continue;
    const before = taken.order
      .slice(0, i)
      .reverse()
      .find((x) => present.has(x));
    const after = taken.order.slice(i + 1).find((x) => present.has(x));
    const prevOrder = before === undefined ? undefined : orderOf(tx, draftId, before);
    const nextOrder = after === undefined ? undefined : orderOf(tx, draftId, after);
    const free = !tx
      .select({ id: segments.id })
      .from(segments)
      .where(and(eq(segments.draftId, draftId), eq(segments.order, row.order)))
      .get();
    const fits =
      row.order >= 0 &&
      free &&
      (prevOrder === undefined || prevOrder < row.order) &&
      (nextOrder === undefined || row.order < nextOrder);
    const at = fits
      ? { order: row.order, shift: false }
      : prevOrder !== undefined
        ? { order: prevOrder + 1, shift: true }
        : insertSlot(tx, draftId, after ? { before: after } : END);
    if (at.shift) shiftFrom(tx, draftId, at.order, 1);
    tx.insert(segments)
      .values({ ...row, draftId, order: at.order })
      .run();
    present.add(id);
  }
  const back = taken.transcripts.filter((row) => byId.has(row.segmentId));
  if (back.length) tx.insert(clipTranscripts).values(back).onConflictDoNothing().run();
}

/**
 * The files of clips taken out and never put back (the editor's redo history is gone): deleted as
 * `deleteSegment` would. A clip that is back in a draft keeps its files.
 */
export async function dropTakenOut(taken: TakenOutClips): Promise<void> {
  release(taken);
  for (const row of taken.rows) {
    const current = await db.select().from(segments).where(eq(segments.id, row.id)).get();
    await afterCommit('drop undone clip', () => deleteRowFiles(row, current));
  }
  await dropHistoryFiles(taken.transcripts.map((row) => row.file));
}

/** Reclaim only explicitly evicted history files, after its replacement checkpoint commits. */
export async function dropHistoryFiles(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    await afterCommit('drop undo media', async () => deleteUnreferencedFile(path));
  }
}

/**
 * Save an edit as settings: the editor's `editState` (applied when the clip plays, and by the
 * export's merge), its timeline length (`editedDurationMs`, for the draft-list SQL), and a cover
 * rendered from the original with the edit applied. Nothing is encoded. Replaces any earlier edit
 * — a legacy baked file included, dropped once the row no longer points at it.
 */
export async function setEditState(segmentId: string, editState: string): Promise<void> {
  await saveEdit(segmentId, editState);
}

/** Change only the sound of a legacy rendered movie, without replacing it or its cover. */
export async function setBakedClipMuted(segmentId: string, muted: boolean): Promise<void> {
  const source = db.select().from(segments).where(eq(segments.id, segmentId)).get();
  if (!source?.editedFilename) throw new Error('The edited video is no longer available.');
  if (clipRender(source).muted === muted) return;
  const { draftId } = source;
  await beginClipMutation(draftId);
  db.transaction((tx) => {
    readUploadLock(draftId, tx);
    const row = tx.select().from(segments).where(eq(segments.id, segmentId)).get();
    if (!row || row.draftId !== draftId || row.editedFilename !== source.editedFilename)
      throw new Error('The edited video changed. Select it again.');
    const history = additionHistoryBefore(expoDb, draftId, 'persisted');
    tx.update(segments)
      .set({ editState: bakedAudioEdit(row, muted) })
      .where(eq(segments.id, segmentId))
      .run();
    // Baked movies are not editable snapshots. Keep unrelated Undo and Redo attached.
    let undoHistory: string | undefined;
    if (history) {
      history.checkpoint = historyCheckpoint(expoDb, draftId);
      undoHistory = serializePersistedHistory(history);
      parsePersistedHistory(undoHistory, draftId);
    }
    tx.update(drafts).set({ lastModified: now, undoHistory }).where(eq(drafts.id, draftId)).run();
  });
}

/** `setEditState` for a typed edit, stored in its canonical form (which `parseEdit` reads). */
export async function setClipEdit(segmentId: string, edit: ParsedEdit): Promise<void> {
  const editState = canonicalEdit(JSON.stringify(edit));
  if (!editState) throw new Error('Unusable clip edit');
  await saveEdit(segmentId, editState);
}

// Edit covers are revision-stamped with `Date.now()`, kept strictly increasing so two edits saved
// in the same millisecond never render into (or delete) the same file.
let lastCoverRev = 0;
function coverRev(): number {
  lastCoverRev = Math.max(Date.now(), lastCoverRev + 1);
  return lastCoverRev;
}

/**
 * Per clip, the edit or revert asked for last (its cover revision). The edit and its cover are
 * written together once the cover is rendered, so a save that finishes after a newer one started
 * stands down rather than land over it.
 */
const latestEditRev = new Map<string, number>();

function invalidateEditWrites(ids: readonly string[]): void {
  for (const id of ids) latestEditRev.set(id, coverRev());
}

// A filler cleanup can create many source ranges. Decode their covers one at a time, including
// replay, instead of opening a native decoder for every retained word boundary at once.
function queueSplitCovers(ids: readonly string[]) {
  queueMissingCovers(ids, 'split');
}

/** Remote pictures also need local covers. Never put decoded images on the sync path. */
export function queueMissingCovers(ids: readonly string[], source: 'split' | 'projection') {
  const queued = ids.map((id) => ({ id, editRev: latestEditRev.get(id) }));
  void (async () => {
    for (const { id, editRev } of queued)
      await afterCommit(source + ' cover', () => refreshMissingCover(id, editRev, source));
  })();
}

/** Check the render key again before installing the newly decoded image. */
async function refreshMissingCover(
  segmentId: string,
  queuedEditRev: number | undefined,
  source: 'split' | 'projection',
): Promise<void> {
  // A cover waiting behind another decoder must never supersede a newer user edit.
  if (latestEditRev.get(segmentId) !== queuedEditRev) return;
  const rev = coverRev();
  // A projection refresh must not take priority over a local edit already in flight.
  if (source === 'split') latestEditRev.set(segmentId, rev);
  const expectedRev = source === 'split' ? rev : queuedEditRev;
  const [row] = await db.select().from(segments).where(eq(segments.id, segmentId));
  const edit = row?.editedFilename ? null : parseEdit(row?.editState);
  if (
    !row ||
    row.thumbnail != null ||
    (source === 'split' && !edit?.baseWindow) ||
    latestEditRev.get(segmentId) !== expectedRev
  )
    return;
  const key = renderKey(row);
  const coverRel = editCoverRelPath(row.draftId, segmentId, rev);
  const ok = await generateThumbnailFile(
    absolutize(row.editedFilename ?? row.originalFilename),
    absolutize(coverRel),
    edit ? { editState: row.editState!, startMs: edit.startMs } : undefined,
  ).catch(() => false);
  const applied =
    ok &&
    latestEditRev.get(segmentId) === expectedRev &&
    db.transaction((tx) => {
      const current = tx.select().from(segments).where(eq(segments.id, segmentId)).get();
      if (!current || current.thumbnail != null || renderKey(current) !== key) return false;
      tx.update(segments).set({ thumbnail: coverRel }).where(eq(segments.id, segmentId)).run();
      return true;
    });
  if (!applied) deleteQuietly(absolutize(coverRel));
}

async function saveEdit(segmentId: string, value: string): Promise<void> {
  if (!parseEdit(value)) throw new Error('The editor returned an unusable edit');
  // Reserve the revision before any asynchronous read/lock check: a structural change that
  // lands anywhere while this request waits must invalidate the whole pre-change intent.
  const rev = coverRev();
  latestEditRev.set(segmentId, rev);
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg || latestEditRev.get(segmentId) !== rev) return;
  const editState = segmentEditValue(seg, value);
  const edit = parseEdit(editState);
  const durationMs = editState == null ? null : editTimelineMs(editState);
  if (!editState || !edit || durationMs == null)
    throw new Error('The editor returned an unusable edit');
  await beginClipMutation(seg.draftId);
  if (latestEditRev.get(segmentId) !== rev) return;
  // The cover first (160–600 ms on a Galaxy S24), then the edit and its cover in one write: the
  // row never holds an edit with another edit's cover, whenever the app stops.
  const coverRel = editCoverRelPath(seg.draftId, segmentId, rev);
  const ok = await generateThumbnailFile(absolutize(seg.originalFilename), absolutize(coverRel), {
    editState,
    startMs: edit.startMs,
  }).catch(() => false);
  if (latestEditRev.get(segmentId) !== rev) {
    if (ok) deleteSegmentFile(coverRel);
    return;
  }
  // A cover that failed leaves none (the clip shows its own first frame) rather than an older
  // edit's. What the row held is read here, so the files it replaces are the ones it referenced.
  const previous = db.transaction((tx) => {
    const row = tx
      .select({ thumbnail: segments.thumbnail, editedFilename: segments.editedFilename })
      .from(segments)
      .where(eq(segments.id, segmentId))
      .get();
    const changes = {
      editState,
      editedFilename: null,
      editedDurationMs: durationMs,
      voiceoverLineage: originalVoiceoverLineage(seg),
    };
    tx.update(segments)
      .set({
        ...changes,
        ...pictureHoldEdits(tx, seg, { ...seg, ...changes }),
        thumbnail: ok ? coverRel : null,
      })
      .where(eq(segments.id, segmentId))
      .run();
    return row;
  });
  await afterCommit('save edit', () => touchDraft(seg.draftId));
  await afterCommit('save edit', async () => {
    // Deleted meanwhile: nothing references the new cover.
    if (!previous) {
      if (ok) deleteSegmentFile(coverRel);
      return;
    }
    if (previous.editedFilename) deleteUnreferencedFile(previous.editedFilename);
    // Drop the replaced cover only now that the row points away from it; the pristine thumb
    // stays for a reset.
    if (previous.thumbnail && previous.thumbnail !== thumbRelPath(seg.draftId, segmentId)) {
      deleteUnreferencedFile(previous.thumbnail);
    }
  });
}

/**
 * Reset a segment back to its pristine original — clear the edit (settings and any legacy baked
 * file), so it plays whole and the editor next opens fresh.
 */
export async function resetEdit(segmentId: string): Promise<void> {
  const rev = coverRev();
  latestEditRev.set(segmentId, rev);
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg || latestEditRev.get(segmentId) !== rev) return;
  const splitReset = resetSegmentEdit(seg);
  if (splitReset != null) {
    await saveEdit(segmentId, splitReset);
    return;
  }
  await beginClipMutation(seg.draftId);
  if (latestEditRev.get(segmentId) !== rev) return;
  // As in `saveEdit`: the pristine cover first, then the cleared edit and that cover in one write,
  // unless a newer edit was asked for meanwhile.
  // Reset can finish rendering after an archive starts. Its own revision never replaces the
  // pristine thumbnail an earlier snapshot may already have captured.
  const thumbRel = editCoverRelPath(seg.draftId, segmentId, rev);
  const ok = await generateThumbnailFile(
    absolutize(seg.originalFilename),
    absolutize(thumbRel),
  ).catch(() => false);
  if (latestEditRev.get(segmentId) !== rev) return;
  const previous = db.transaction((tx) => {
    const row = tx
      .select({ thumbnail: segments.thumbnail, editedFilename: segments.editedFilename })
      .from(segments)
      .where(eq(segments.id, segmentId))
      .get();
    const changes = {
      editState: null,
      editedFilename: null,
      editedDurationMs: null,
      voiceoverLineage: originalVoiceoverLineage(seg),
    };
    tx.update(segments)
      .set({
        ...changes,
        ...pictureHoldEdits(tx, seg, { ...seg, ...changes }),
        thumbnail: ok ? thumbRel : null,
      })
      .where(eq(segments.id, segmentId))
      .run();
    return row;
  });
  await afterCommit('revert edits', () => touchDraft(seg.draftId));
  await afterCommit('revert edits', async () => {
    // Drop the now-orphaned edited file and thumb only after the row no longer references them.
    const edited = previous?.editedFilename ?? seg.editedFilename;
    if (edited) {
      deleteUnreferencedFile(edited);
      deleteUnreferencedFile(editedThumbRelPath(edited));
    }
    // The prior cover, read as it was replaced — never the fresh `thumbRel`.
    if (previous?.thumbnail && previous.thumbnail !== thumbRel) {
      deleteUnreferencedFile(previous.thumbnail);
    }
  });
}

/** Choose a range in the edited beat's playback clock. Keep its neighbours on their original
 * side of the cut and move the selected piece, never a second copy of that footage. */
function hookPieces(original: Segment, range?: ClipWindow) {
  const error = hookRangeError(original, range);
  if (error) throw new Error(error);
  if (!range) return { hook: original, rest: [] };
  const duration = effMs(original);
  const { startMs, endMs } = range;
  const { inMs, speed } = clipRender(original);
  let hook = original;
  const rest: Segment[] = [];
  if (startMs > CLOCK_TOLERANCE_MS) {
    const { left, right } = splitSegmentAt(hook, inMs + startMs * speed, Crypto.randomUUID());
    rest.push(left);
    hook = right;
  }
  if (endMs < duration - CLOCK_TOLERANCE_MS) {
    const { left, right } = splitSegmentAt(hook, inMs + endMs * speed, Crypto.randomUUID());
    rest.push(right);
    hook = left;
  }
  return { hook, rest };
}

/**
 * Use one structural receipt for both the designation and the move. Undo replaces the touched
 * rows (including a previous hook) in their old slots. Redo restores the promoted cut. As with
 * a deletion, a whole-beat move needs a receipt id even when it creates no right-hand piece.
 */
export async function promoteHook(
  draftId: string,
  segmentId: string,
  range?: ClipWindow,
  expectedKey?: string,
): Promise<void> {
  assertEditable();
  await waitForClipWrites();
  await waitForUndoHistory();
  const result = db.transaction((tx) => {
    const job = readUploadLock(draftId, tx);
    const before = additionHistoryBefore(expoDb, draftId);
    // Direct Export can reach this gate before its captions reader. Adopt legacy edits
    // while their signature still matches, so the hook and Undo both carry the words.
    adoptMergedCaptionEditInTransaction(tx, draftId);
    const all = tx
      .select()
      .from(segments)
      .where(eq(segments.draftId, draftId))
      .orderBy(asc(segments.order))
      .all();
    const original = all.find((s) => s.id === segmentId);
    if (!original) throw new Error('This beat is no longer in the project.');
    if (expectedKey !== undefined && expectedKey !== renderKey(original))
      throw new Error('The beat changed. Preview the hook again.');
    const { hook, rest } = hookPieces(original, range);
    const previous = all.filter((s) => s.isHook && s.id !== segmentId);
    if (original.isHook && original === all[0] && !rest.length && !previous.length) return;
    const touched = [original, ...previous];
    const transcripts = tx
      .select()
      .from(clipTranscripts)
      .where(
        inArray(
          clipTranscripts.segmentId,
          touched.map((s) => s.id),
        ),
      )
      .all();
    const added = [hook, ...rest].filter((s) => s.id !== segmentId);
    const receipt: SplitReceipt = {
      hook: true,
      before: {
        draftId,
        rows: savedReplayRows(tx, draftId, touched),
        order: all.map((s) => s.id),
        transcripts,
      },
      rightId: added[0]?.id ?? Crypto.randomUUID(),
      fullyRemoved: false,
    };
    const [counter] = tx
      .update(drafts)
      .set({ lastClipNumber: sql`${drafts.lastClipNumber} + ${added.length}`, lastModified: now })
      .where(eq(drafts.id, draftId))
      .returning({ number: drafts.lastClipNumber })
      .all();
    let label = counter.number - added.length;
    // Park the old slots before assigning dense positive positions under the unique index.
    tx.update(segments)
      .set({ order: sql`-${segments.order} - 1`, isHook: null })
      .where(eq(segments.draftId, draftId))
      .run();
    const next = [hook, ...all.flatMap((s) => (s === original ? rest : [s]))];
    next.forEach((piece, order) => {
      const isHook = order === 0 || null;
      if (!rest.length || (piece !== hook && !rest.includes(piece))) {
        tx.update(segments).set({ order, isHook }).where(eq(segments.id, piece.id)).run();
        return;
      }
      const { inMs, outMs } = clipRender(piece);
      const fresh = piece.id !== original.id;
      const row = {
        ...piece,
        order,
        isHook,
        thumbnail: fresh ? null : original.thumbnail,
        label: fresh ? String(++label) : original.label,
        callouts: copyCallouts(original, fresh ? Crypto.randomUUID : null, {
          startMs: inMs,
          endMs: outMs,
          holdEndMs: piece.holdEndMs,
        }),
      };
      if (!fresh) {
        tx.update(segments).set(row).where(eq(segments.id, piece.id)).run();
        return;
      }
      tx.insert(segments).values(row).run();
      const copied = transcripts
        .filter((t) => t.segmentId === segmentId)
        .map((t) => ({ ...t, segmentId: piece.id }));
      if (copied.length) tx.insert(clipTranscripts).values(copied).run();
    });
    noteHeldFiles(tx, takenFiles(receipt.before));
    const history = checkpointInsertedClips(
      expoDb,
      tx,
      draftId,
      before,
      added.slice(1).map((s) => s.id),
      [receipt],
    );
    assertCutHistoryRetained(
      tx,
      draftId,
      [receipt],
      'This hook is too large to keep in Undo. The timeline is unchanged.',
    );
    const notify = job ? cancelJobForChangeInTransaction(tx, draftId, 'edited') : undefined;
    return { notify, history, receipt, added };
  });
  if (!result) return;
  result.notify?.();
  if (result.added.length) {
    invalidateEditWrites([segmentId]);
    queueSplitCovers(result.added.map((s) => s.id));
  }
  // Standalone Export has no editor session. Its saved history already protects the files.
  if (acceptUndoAddition(draftId, result.history.stacks)) hold(result.receipt.before);
  await afterCommit('drop invalidated undo media', () => dropHistoryFiles(result.history.removed));
}

/**
 * Persist a new clip ordering (ids in target order) for a single draft: the clips named take the
 * slots they hold between them, in this order, and every other clip keeps its own. So an order
 * worked out before clips were inserted (the editor's queued write, `draft-writes.ts`) still
 * applies over them without colliding: the new clips stay where they went, and ids that have
 * gone are skipped.
 */
export async function reorderSegments(orderedIds: string[]): Promise<void> {
  if (orderedIds.length === 0) return;
  const [target] = await db
    .select({ draftId: segments.draftId })
    .from(segments)
    .where(inArray(segments.id, orderedIds))
    .limit(1);
  if (!target) return;
  await beginClipMutation(target.draftId);
  db.transaction((tx) => {
    const rows = tx
      .select({ id: segments.id, order: segments.order })
      .from(segments)
      .where(and(eq(segments.draftId, target.draftId), inArray(segments.id, orderedIds)))
      .orderBy(asc(segments.order))
      .all();
    const present = new Set(rows.map((r) => r.id));
    const ids = [...new Set(orderedIds)].filter((id) => present.has(id));
    if (ids.length === 0) return;
    // Two passes: SQLite checks UNIQUE per row, so renumbering in place would collide with rows
    // still holding their old slot. Park these rows on distinct negatives first, then assign
    // their final slots (the ones they held: no other row has them) via one CASE update.
    tx.update(segments)
      .set({ order: sql`-${segments.order} - 1` })
      .where(inArray(segments.id, ids))
      .run();
    const finalOrder = sql`case ${sql.join(
      ids.map((id, i) => sql`when ${segments.id} = ${id} then ${rows[i].order}`),
      sql` `,
    )} else ${segments.order} end`;
    tx.update(segments).set({ order: finalOrder }).where(inArray(segments.id, ids)).run();
    tx.update(drafts).set({ lastModified: now }).where(eq(drafts.id, target.draftId)).run();
  });
}

export async function renameDraft(draftId: string, name: string | null): Promise<void> {
  // Locked too — the name rides the upload as the video's title. The video itself doesn't
  // change, so the persisted export stays valid.
  assertEditable();
  await takeOutForChange(draftId, 'edited');
  await db.update(drafts).set({ name, lastModified: now }).where(eq(drafts.id, draftId));
}

/** A manual save, including a deliberate clear, owns the description from then on. */
export function setDraftDescription(draftId: string, description: string): Promise<void> {
  return saveProjectDetails(draftId, { description });
}

/** Refresh text from a complete mix (null for no speech), respecting authored text and active uploads. */
export function fillDraftDescription(draftId: string, text: string | null): boolean {
  const description = text === null ? null : text.trim();
  if (description === '' || libraryNewerSchema()) return false;
  const result = db
    .update(drafts)
    .set({ description, descriptionGenerated: description !== null })
    .where(
      and(
        eq(drafts.id, draftId),
        or(isNull(drafts.description), eq(drafts.descriptionGenerated, true)),
        sql`${drafts.description} IS NOT ${description}`,
        sql`${drafts.uploadStatus} IS NOT 'uploading'`,
        notExists(
          db
            .select({ id: uploadJobs.draftId })
            .from(uploadJobs)
            .where(
              and(
                eq(uploadJobs.draftId, draftId),
                inArray(uploadJobs.state, [...LOCKED_JOB_STATES]),
              ),
            ),
        ),
      ),
    )
    .run();
  return result.changes > 0;
}

/**
 * Turn the draft's captions off or back on (the embed's per-video switch). Locked like a rename:
 * the captions ride the Send as their own part, so a queued, paused or failed Send is taken out
 * (the next Send writes its parts again) and one that is uploading refuses with `draft.locked`.
 * Setting what is already set changes nothing, a queued Send included.
 */
export async function setDraftCaptionsOff(draftId: string, off: boolean): Promise<void> {
  // An edit, refused before the queued Send is taken out.
  assertEditable();
  if ((await isCaptionsOff(draftId)) === off) return;
  await takeOutForChange(draftId, 'edited');
  await setCaptionsOff(draftId, off);
}

/**
 * Store clips' edited captions (`setCaptionEdits`), locked like the captions switch: the words
 * ride the Send in its captions part, so a queued, paused or failed Send is taken out first.
 */
export async function setDraftCaptionEdits(
  draftId: string,
  values: ReadonlyMap<string, string | null>,
): Promise<void> {
  if (values.size === 0) return;
  assertEditable();
  await takeOutForChange(draftId, 'edited');
  await setCaptionEdits(values);
}

/**
 * Move the draft's captions (`setCaptionY`), locked like the captions switch: their place rides
 * the Send, so a queued, paused or failed Send is taken out first. Setting where they already sit
 * changes nothing, a queued Send included.
 */
export async function setDraftCaptionY(draftId: string, y: number | null): Promise<void> {
  assertEditable();
  if ((await getCaptionY(draftId)) === y) return;
  await takeOutForChange(draftId, 'edited');
  await setCaptionY(draftId, y);
}

/**
 * Copy a draft under a fresh id: its clips' files, and its rows with edits, clip names, captions
 * (or their being turned off) and clip transcripts carried over, their paths pointing at the copies. Not carried: the upload
 * pairing (a copy is a new, unsent draft), the place (a link's or a host's: a copy isn't for the
 * original's place) and the merged export (derived, merged again on export). The files are
 * copied first and the rows committed in one transaction; a failure removes the copy's files.
 * Returns the new draft's id.
 */
export async function duplicateDraft(draftId: string): Promise<string> {
  assertEditable();
  const source = await getDraftForExport(draftId);
  if (!source) throw new Error(`duplicateDraft: draft ${draftId} not found`);
  const copyId = Crypto.randomUUID();
  const newIds = new Map(source.segments.map((s) => [s.id, Crypto.randomUUID()]));
  // A file named after something else (e.g. a clip sharing another's original) keeps its name:
  // the copy's folder is new.
  const remap = clipFileRemap(copyId, (stem) => newIds.get(stem) ?? stem);
  const transcripts =
    newIds.size === 0
      ? []
      : await db
          .select()
          .from(clipTranscripts)
          .where(inArray(clipTranscripts.segmentId, [...newIds.keys()]));
  const narration = await db
    .select()
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(asc(voiceoverTakes.sequence));

  try {
    const narrationRows: (typeof voiceoverTakes.$inferInsert)[] = [];
    for (const take of narration) {
      const takeId = Crypto.randomUUID();
      const extension = take.filename.slice(take.filename.lastIndexOf('.') + 1);
      const filename = voiceoverRelPath(copyId, takeId, extension);
      if (!(await copyRelFile(take.filename, filename))) {
        throw new Error('One of its narration recordings is missing.');
      }
      const edit = parseCaptionEdit(take.captionEdit);
      narrationRows.push({
        ...take,
        id: takeId,
        draftId: copyId,
        filename,
        captionEdit:
          edit?.file === take.filename
            ? JSON.stringify({ ...edit, file: filename })
            : take.captionEdit,
      });
    }
    const segmentRows: (typeof segments.$inferInsert)[] = [];
    // Clips can share an original: each file is copied once.
    const copied = new Set<string>();
    for (const seg of source.segments) {
      const files = [
        seg.originalFilename,
        seg.editedFilename,
        seg.stillImage,
        seg.stabilizationSource,
      ].filter((f): f is string => !!f);
      for (const rel of files) {
        if (copied.has(rel)) continue;
        copied.add(rel);
        if (!(await copyRelFile(rel, remap(rel)))) {
          console.warn('[drafts] duplicate: missing clip file', rel);
          throw new Error('One of its clips’ video is missing.');
        }
      }
      // A cover that won't copy leaves none (the clip shows its own first frame).
      const thumbnail =
        seg.thumbnail && (await copyRelFile(seg.thumbnail, remap(seg.thumbnail)))
          ? remap(seg.thumbnail)
          : null;
      const caption = parseCaptionEdit(seg.captionEdit);
      segmentRows.push({
        ...seg,
        voiceoverLineage: seg.voiceoverLineage ?? seg.id,
        addedAt: Date.now(),
        id: newIds.get(seg.id)!,
        draftId: copyId,
        originalFilename: remap(seg.originalFilename),
        stabilization: seg.stabilization,
        stabilizationSource: seg.stabilizationSource ? remap(seg.stabilizationSource) : null,
        stillImage: seg.stillImage ? remap(seg.stillImage) : null,
        editedFilename: seg.editedFilename ? remap(seg.editedFilename) : null,
        thumbnail,
        captionEdit: caption ? JSON.stringify({ ...caption, file: remap(caption.file) }) : null,
      });
    }
    db.transaction((tx) => {
      tx.insert(drafts)
        .values({
          id: copyId,
          name: `${source.draft.name || 'Untitled'} copy`,
          description: source.draft.description,
          descriptionGenerated: source.draft.descriptionGenerated,
          titleCard: source.draft.titleCard,
          burnCaptions: source.draft.burnCaptions,
          captionY: source.draft.captionY,
          voiceoverLayout: source.draft.voiceoverLayout,
          captionsOff: source.draft.captionsOff,
          isSummary: source.draft.isSummary,
          tutorFormat: source.draft.tutorFormat,
          lastClipNumber: source.draft.lastClipNumber,
          createdVia: source.draft.createdVia,
        })
        .run();
      if (source.draft.captionsOff) {
        tx.insert(settingsTable).values(legacyCaptionsOffRow(copyId)).onConflictDoNothing().run();
      }
      if (segmentRows.length > 0) tx.insert(segments).values(segmentRows).run();
      for (let i = 0; i < narrationRows.length; i += 100) {
        tx.insert(voiceoverTakes)
          .values(narrationRows.slice(i, i + 100))
          .run();
      }
      if (transcripts.length > 0) {
        tx.insert(clipTranscripts)
          .values(
            transcripts.map((t) => ({
              ...t,
              segmentId: newIds.get(t.segmentId)!,
              file: remap(t.file),
            })),
          )
          .run();
      }
    });
  } catch (e) {
    deleteDraftDir(copyId);
    throw e;
  }
  return copyId;
}

/**
 * Where a copied clip's files go in draft `draftId`: `drafts/{draft}/segments/{stem}.…` → the
 * draft's segments folder, the name's stem (a clip id, for every file but a clip sharing another's
 * original) given by `stemFor`, the rest of the name (`.edited.{rev}.mp4`, `.cover.{rev}.jpg`) kept.
 */
function clipFileRemap(draftId: string, stemFor: (stem: string) => string) {
  return (rel: string) => {
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    const stem = name.split('.')[0];
    return `drafts/${draftId}/segments/${stemFor(stem)}${name.slice(stem.length)}`;
  };
}

/** What `copyClipsInto` did. */
export type CopiedClips = {
  /** The draft they went to; null when a function target was never needed (nothing to copy). */
  draftId: string | null;
  /** The copies' ids, in their order in the target draft (the source's order). */
  segmentIds: string[];
  /** Clips asked for and not copied: gone from the source by then, or their video missing. */
  skipped: number;
};

/**
 * Copy clips of one draft into another at `anchor` ("From another Pulse", #308), in the source's
 * order: each clip's files (its video, a legacy baked edit's file, its cover) under fresh ids, and
 * its row with its edit (trim, speed, rotation, flip, crop, mute), its captions (`captionEdit`)
 * and its clip transcripts, their paths pointing at the copies. The copies get the target's next
 * clip numbers, and go in through `insertSegments`, so they're one addition (the editor's one undo
 * step). The source is only read: it may be locked (uploading); the target may not, and a locked
 * one is refused before anything is copied. `target` may be a function (a recorder that hasn't
 * made its draft yet): it's called just before the first file is copied, so a copy with nothing
 * to copy (every video missing) makes no draft (`draftId` null).
 *
 * The clips are as they were when the copy started: a clip deleted from the source meanwhile, or
 * one whose video is missing, is skipped (`skipped`); one whose cover went meanwhile (an edit
 * replacing it) comes without one and shows its own first frame. The files are copied first
 * (`onProgress(done, total)` after each clip), then the rows go in in one transaction. A file
 * copy that fails (a full disk), or a transaction that does, deletes every copy's files and
 * throws: nothing is added.
 */
export async function copyClipsInto(
  target: string | (() => Promise<string>),
  sourceDraftId: string,
  segmentIds: readonly string[],
  anchor: ClipAnchor | (() => ClipAnchor),
  onProgress?: (done: number, total: number) => void,
): Promise<CopiedClips> {
  assertEditable();
  const checkTarget = async (id: string) => {
    if (id === sourceDraftId) throw new Error('copyClipsInto: clips are copied into another draft');
    await assertNotUploading(id);
    const [row] = await db.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, id));
    if (!row) throw new LibraryError('not_found', `Draft ${id} doesn't exist.`);
  };
  let targetDraftId = typeof target === 'string' ? target : null;
  if (targetDraftId !== null) await checkTarget(targetDraftId);
  const prepared = await prepareClipsCopy(
    async () => {
      if (targetDraftId === null) {
        targetDraftId = await (target as () => Promise<string>)();
        await checkTarget(targetDraftId);
      }
      return targetDraftId;
    },
    sourceDraftId,
    segmentIds,
    onProgress,
  );
  if (prepared.copies.length === 0 || targetDraftId === null) {
    return { draftId: targetDraftId, segmentIds: [], skipped: prepared.skipped };
  }
  try {
    const added = await insertSegments(
      targetDraftId,
      anchor,
      prepared.copies,
      prepared.transcripts,
    );
    return { draftId: targetDraftId, segmentIds: added, skipped: prepared.skipped };
  } catch (e) {
    prepared.cleanup();
    throw e;
  }
}

/** File copies ready for a single metadata commit. The caller cleans them up on failure. */
export type PreparedClips = {
  copies: NewSegment[];
  transcripts: (typeof clipTranscripts.$inferInsert)[];
  skipped: number;
  cleanup: () => void;
};

/**
 * Stage the same independent media/caption copies used by `copyClipsInto`, without inserting
 * any rows. A Summary stages every source first, then commits its entire draft in one SQLite
 * transaction: a failed copy or a killed app can never leave a partial summary checkpoint.
 */
export async function prepareClipsCopy(
  target: () => Promise<string>,
  sourceDraftId: string,
  segmentIds: readonly string[],
  onProgress?: (done: number, total: number) => void,
): Promise<PreparedClips> {
  assertEditable();
  const wanted = new Set(segmentIds);
  const rows = (await segmentsForDraft(sourceDraftId)).filter((s) => wanted.has(s.id));
  const transcripts =
    rows.length === 0
      ? []
      : await db
          .select()
          .from(clipTranscripts)
          .where(
            inArray(
              clipTranscripts.segmentId,
              rows.map((r) => r.id),
            ),
          );
  const newIds = new Map(rows.map((r) => [r.id, Crypto.randomUUID()]));
  // A file named after something else (a clip sharing another's original) gets a fresh name too:
  // the target may already hold an earlier copy of it under its old one.
  const otherStems = new Map<string, string>();
  const stemFor = (stem: string) => {
    const id = newIds.get(stem) ?? otherStems.get(stem) ?? Crypto.randomUUID();
    if (!newIds.has(stem)) otherStems.set(stem, id);
    return id;
  };
  // Resolve lazily: the recorder need not make an empty draft when all sources are missing.
  let targetDraftId: string | null = null;
  let remapInto: ((rel: string) => string) | null = null;
  const remap = (rel: string) => {
    if (!remapInto) throw new Error('copyClipsInto: no target yet');
    return remapInto(rel);
  };
  const resolveTarget = async () => {
    if (targetDraftId === null) {
      targetDraftId = await target();
    }
    remapInto ??= clipFileRemap(targetDraftId, stemFor);
  };

  // Each file once (clips can share an original), and every copy written, for the clean-up. False
  // only when the source file is missing (that clip is skipped); a copy that fails (a full disk)
  // throws, its partial file removed, and ends the whole copy below.
  const copiedOk = new Map<string, boolean>();
  const written: string[] = [];
  const copy = async (rel: string): Promise<boolean> => {
    const known = copiedOk.get(rel);
    if (known !== undefined) return known;
    let ok = relFileExists(rel);
    if (ok) {
      await resolveTarget();
      const to = remap(rel);
      try {
        ok = await copyRelFile(rel, to);
      } catch (e) {
        deleteQuietly(absolutize(to));
        throw e;
      }
    }
    copiedOk.set(rel, ok);
    if (ok) written.push(remap(rel));
    return ok;
  };
  const deleteWritten = (keep: ReadonlySet<string> = new Set()) => {
    for (const rel of written) if (!keep.has(rel)) deleteQuietly(absolutize(rel));
  };

  const copies: NewSegment[] = [];
  const copiedFrom = new Set<string>();
  try {
    for (const [i, seg] of rows.entries()) {
      const sources = [
        seg.originalFilename,
        seg.editedFilename,
        seg.stillImage,
        seg.stabilizationSource,
      ].filter((f): f is string => !!f);
      let ok = true;
      for (const rel of sources) ok = ok && (await copy(rel));
      if (ok) {
        // A missing cover leaves none (the clip shows its own first frame).
        const thumbnail =
          seg.thumbnail && (await copy(seg.thumbnail)) ? remap(seg.thumbnail) : null;
        const caption = parseCaptionEdit(seg.captionEdit);
        const id = newIds.get(seg.id)!;
        copies.push({
          id,
          title: seg.title,
          originalFilename: remap(seg.originalFilename),
          stabilization: seg.stabilization,
          stabilizationSource: seg.stabilizationSource ? remap(seg.stabilizationSource) : null,
          stillImage: seg.stillImage ? remap(seg.stillImage) : null,
          holdEndMs: seg.holdEndMs,
          durationMs: seg.durationMs,
          thumbnail,
          editedFilename: seg.editedFilename ? remap(seg.editedFilename) : null,
          editedDurationMs: seg.editedDurationMs,
          editState: seg.holdEndMs ? editWithPictureHold(seg, seg.holdEndMs) : seg.editState,
          callouts: copyCallouts(seg, Crypto.randomUUID, undefined, id),
          captionEdit: caption ? JSON.stringify({ ...caption, file: remap(caption.file) }) : null,
        });
        copiedFrom.add(seg.id);
      } else {
        console.warn('[drafts] copy clips: a clip’s video is missing; skipped', seg.id);
      }
      onProgress?.(i + 1, rows.length);
    }
  } catch (e) {
    deleteWritten();
    throw e;
  }
  // The files of clips skipped part-way (their cover, a first file) go now.
  const used = new Set(
    copies.flatMap((c) =>
      [
        c.originalFilename,
        c.editedFilename,
        c.stillImage,
        c.stabilizationSource,
        c.thumbnail,
      ].filter((f): f is string => !!f),
    ),
  );
  deleteWritten(used);
  const skipped = wanted.size - copies.length;
  if (copies.length === 0 || targetDraftId === null) {
    return { copies: [], transcripts: [], skipped, cleanup: () => deleteWritten() };
  }

  return {
    copies,
    transcripts: transcripts
      .filter((t) => copiedFrom.has(t.segmentId))
      .map((t) => ({ ...t, segmentId: newIds.get(t.segmentId)!, file: remap(t.file) })),
    skipped,
    cleanup: () => deleteWritten(),
  };
}

/** Delete a draft (segments cascade), its on-disk directory (clips + export) and its saved link. */
export async function deleteDraft(draftId: string): Promise<void> {
  // No `assertEditable`: a library a newer Pulse migrated still deletes (AD34). The job goes
  // first, through the outbox, so the host releases its target and the TUS uploads are deleted
  // (the FK cascade would drop the row without either).
  // No await between checking the link and deleting the rows. Sharing can start
  // from another screen while a confirmation dialog is open.
  takeOutForChange(draftId, 'deleted');
  db.transaction((tx) => {
    tx.delete(drafts).where(eq(drafts.id, draftId)).run();
    tx.delete(localSettings)
      .where(inArray(localSettings.key, [publishedLinkKey(draftId), REPLY_PREFIX + draftId]))
      .run();
  });
  deleteDraftMedia(draftId);
  await Promise.all([deleteSavedLink(draftId), deleteSavedLink(alternateLinkSlot(draftId))]);
}

/** Delete only this explicitly removed draft's unreferenced files, preserving shared sources. */
export function deleteDraftMedia(draftId: string): boolean {
  let referenced: Set<string>;
  try {
    referenced = referencedMediaPaths(expoDb);
  } catch (error) {
    console.warn('[drafts] retained recovery data prevented folder cleanup', error);
    return false;
  }
  const prefix = `drafts/${draftId}/`;
  const kept = [...new Set([...referenced, ...heldMediaPaths()])].filter((path) =>
    path.startsWith(prefix),
  );
  // Only a named deletion creates this retry input. Once its last owner/active operation lets
  // go, the existing launch journal reclaims it without sweeping unrelated recovery files.
  if (kept.length) db.transaction((tx) => noteHeldFiles(tx, kept));
  return (kept.length ? deleteDraftDir(draftId, new Set(kept)) : deleteDraftDir(draftId)) !== false;
}

// Upload pairing -------------------------------------------------------------------------------

const PUBLISHED_LINK_PREFIX = 'publishedLink.';
const publishedLinkKey = (draftId: string) => PUBLISHED_LINK_PREFIX + draftId;
const alternateLinkSlot = (draftId: string) => 'next.' + draftId;

/** Two Keychain slots keep the previous URL readable until the new link and its completion
 * commit. The device-local setting contains only the name of the active slot. */
export function publishedLinkSlot(draftId: string): string | null {
  const row = db
    .select({ slot: localSettings.value })
    .from(localSettings)
    .where(eq(localSettings.key, publishedLinkKey(draftId)))
    .get();
  if (row?.slot === '') return null;
  return row?.slot === alternateLinkSlot(draftId) ? row.slot : draftId;
}

export function nextPublishedLinkSlot(draftId: string): string {
  return publishedLinkSlot(draftId) === draftId ? alternateLinkSlot(draftId) : draftId;
}

/**
 * Claim a pool destination for a draft: the draft is `uploading` (and locked, see
 * `assertNotUploading`) from this write on. Written BEFORE the pool row is removed, so a kill
 * between the two leaves an `uploading` draft for the launch check to fail cleanly, never a spent
 * link with nothing to show for it. The link's bearer token isn't stored with the draft: the
 * upload carries it in memory, and nothing needs it once the upload settles.
 */
export async function setUploadDestination(
  draftId: string,
  destination: Pick<PairedDestination, 'server' | 'artifactId' | 'ref'>,
): Promise<void> {
  db.transaction((tx) => {
    // Versions before the index put their link in the draft-id slot. Remember it before a
    // new attempt can replace the only indication that this draft was previously published.
    tx.run(sql`insert into ${localSettings} (key,value) select ${publishedLinkKey(draftId)}, ${draftId}
      from ${drafts} where ${drafts.id} = ${draftId} and ${drafts.uploadStatus} = 'uploaded'
      on conflict(key) do nothing`);
    tx.update(drafts)
      .set({
        uploadServer: destination.server,
        uploadRef: destination.ref ?? null,
        uploadArtifactId: destination.artifactId,
        uploadStatus: 'uploading',
        lastModified: now,
      })
      .where(eq(drafts.id, draftId))
      .run();
  });
}

/**
 * Settle a finished upload: `uploaded` only if the draft is still `uploading` this same artifact.
 * Returns whether it did — `false` means a cancel or failure cleared the pairing first, and that
 * outcome stands. A null link slot records a completed delivery with no saved receipt.
 */
export async function markUploaded(
  draftId: string,
  artifactId: string,
  linkSlot?: string | null,
): Promise<boolean> {
  return db.transaction((tx) => {
    const rows = tx
      .update(drafts)
      .set({ uploadStatus: 'uploaded', lastModified: now })
      .where(
        and(
          eq(drafts.id, draftId),
          eq(drafts.uploadStatus, 'uploading'),
          eq(drafts.uploadArtifactId, artifactId),
        ),
      )
      .returning({ id: drafts.id })
      .all();
    if (!rows.length) return false;
    if (linkSlot !== undefined) {
      // Missing index rows refer to pre-index receipts in the draft-id slot.
      // An explicitly empty index supersedes that receipt.
      const value = linkSlot ?? '';
      tx.insert(localSettings)
        .values({ key: publishedLinkKey(draftId), value })
        .onConflictDoUpdate({ target: localSettings.key, set: { value } })
        .run();
    }
    return true;
  });
}

/**
 * Unpair a draft whose upload failed or was cancelled: clear its upload columns — only while it's
 * still `uploading`, so a finished upload is never cleared. Given `artifactId`, only while it's
 * uploading that link, so an upload's own failure can't unpair a newer claim. Returns whether it
 * did; `false` means the upload already settled the other way.
 */
export async function burnUploadPairing(
  draftId: string,
  artifactId?: string,
  afterBurn?: (tx: Tx) => void,
): Promise<boolean> {
  return db.transaction((tx) => {
    const rows = tx
      .update(drafts)
      .set({
        uploadServer: null,
        uploadRef: null,
        uploadArtifactId: null,
        uploadStatus: null,
        lastModified: now,
      })
      .where(
        and(
          eq(drafts.id, draftId),
          eq(drafts.uploadStatus, 'uploading'),
          artifactId === undefined ? undefined : eq(drafts.uploadArtifactId, artifactId),
        ),
      )
      .returning({ id: drafts.id })
      .all();
    if (!rows.length) return false;
    afterBurn?.(tx);
    return true;
  });
}

/** Read Keychain only for drafts with a prior delivery. Older releases used the draft-id slot.
 * The current delivery is separate so a previous playback URL never grants a newer host return. */
export async function publishedLinkCandidates() {
  return db
    .select({
      id: drafts.id,
      slot: localSettings.value,
      status: drafts.uploadStatus,
      server: drafts.uploadServer,
      artifactId: drafts.uploadArtifactId,
    })
    .from(drafts)
    .leftJoin(localSettings, eq(localSettings.key, sql`${PUBLISHED_LINK_PREFIX} || ${drafts.id}`))
    .where(
      sql`(${drafts.uploadStatus} = 'uploaded' and ${localSettings.key} is null)
      or ${localSettings.value} <> ''`,
    )
    .all();
}

/**
 * Drafts marked `uploading` — at launch, the uploads a killed app never finished. Never one with
 * an outbox job: that upload is the embed's, and its own launch rule resumes it (AD33).
 */
export async function getUploadingDraftIds(): Promise<string[]> {
  const rows = await db
    .select({ id: drafts.id })
    .from(drafts)
    .where(
      and(
        eq(drafts.uploadStatus, 'uploading'),
        sql`not exists (select 1 from ${uploadJobs} where ${uploadJobs.draftId} = ${drafts.id})`,
      ),
    );
  return rows.map((r) => r.id);
}

// Draft transfer (.pulse export/import) ----------------------------------------------------

/** Load a draft's draft row + ordered segments for packing into a `.pulse` bundle. */
export async function getDraftForExport(
  draftId: string,
): Promise<{ draft: Draft; segments: Segment[] } | null> {
  const [draft] = await db.select().from(drafts).where(eq(drafts.id, draftId));
  if (!draft) return null;
  const rows = await segmentsForDraft(draftId);
  return { draft, segments: rows };
}

/**
 * Insert an imported draft and its segments in one transaction. Caller mints fresh ids and
 * writes the clip files first; this only commits the rows once the media is on disk.
 */
export async function insertImportedDraft(
  draft: typeof drafts.$inferInsert,
  segmentRows: (typeof segments.$inferInsert)[],
  // OS-delivered media can be delivered again until its source is acknowledged.
  // Commit that delivery's local receipt with the draft, even if the user later deletes it.
  receipt?: { key: string; value: string },
): Promise<void> {
  assertEditable();
  db.transaction((tx) => {
    tx.insert(drafts).values(draft).run();
    if (segmentRows.length > 0)
      tx.insert(segments)
        .values(
          segmentRows.map((segment) => ({
            ...segment,
            addedAt: segment.addedAt ?? draft.lastModified ?? draft.createdAt ?? Date.now(),
          })),
        )
        .run();
    if (receipt) writeLocalReceipt(tx, receipt);
  });
}
