import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import { evaluateCut, isHookDuration, type TutorFormat } from '@/core/tutor';
import { deleteDraftDir } from '@/utils/file-store';
import { effMs, type SegmentPlayback } from '@/utils/segment-window';
import { db } from './client';
import { prepareClipsCopy, type PreparedClips } from './drafts';
import { assertEditable } from './host-context';
import { mutedEdit } from './individual-mutes';
import { copyOpeningNarration, readProjectCutSource } from './project-cut';
import { clipTranscripts, drafts, segments, voiceoverTakes, type VoiceoverTake } from './schema';
import { adoptMergedCaptionEdit } from './transcripts';

/** Each source beat's own addition date, never its project's creation or most recent edit. */
export type SummaryBeat = {
  projectId: string;
  projectName: string | null;
  contextServer: string | null;
  contextRef: string | null;
  segmentId: string;
  addedAt: number;
  order: number;
  durationMs: number;
  playback?: SegmentPlayback;
  isHook?: boolean | null;
  projectFormat?: TutorFormat | null;
};

/** Grouped by project, then in its existing beat order. Summary copies never become sources. */
export const summaryBeatsQuery = db
  .select({
    projectId: drafts.id,
    projectName: drafts.name,
    contextServer: drafts.contextServer,
    contextRef: drafts.contextRef,
    segmentId: segments.id,
    addedAt: segments.addedAt,
    order: segments.order,
    isHook: segments.isHook,
    projectFormat: drafts.tutorFormat,
    durationMs: sql<number>`coalesce(${segments.editedDurationMs}, ${segments.durationMs}) + coalesce(${segments.holdEndMs}, 0)`,
    // Summary totals use the stored milliseconds. Hook eligibility needs the exact edit clock.
    playback: {
      originalFilename: segments.originalFilename,
      editedFilename: segments.editedFilename,
      durationMs: segments.durationMs,
      editedDurationMs: segments.editedDurationMs,
      editState: segments.editState,
      holdEndMs: segments.holdEndMs,
    },
  })
  .from(drafts)
  .innerJoin(segments, eq(segments.draftId, drafts.id))
  .where(eq(drafts.isSummary, false))
  .orderBy(desc(drafts.lastModified), asc(drafts.id), asc(segments.order));

/** Only actual collections advance the window. A duplicate keeps the marker, not the cutoff. */
function latestCollection(standUp: boolean) {
  return db
    .select({
      id: drafts.id,
      name: drafts.name,
      createdAt: drafts.createdAt,
      summaryCutoffAt: drafts.summaryCutoffAt,
    })
    .from(drafts)
    .where(
      and(
        isNotNull(drafts.summaryCutoffAt),
        standUp
          ? eq(drafts.tutorFormat, 'stand-up')
          : or(isNull(drafts.tutorFormat), ne(drafts.tutorFormat, 'stand-up')),
      ),
    )
    .orderBy(desc(drafts.summaryCutoffAt), desc(drafts.createdAt), asc(drafts.id))
    .limit(1);
}

export const latestSummaryQuery = latestCollection(false);
export const latestStandUpQuery = latestCollection(true);

/** Filter the complete timeline BEFORE checking dates. A range cannot turn one matching
 * beat from a longer project into a standalone hook. Rows are grouped in timeline order. */
export function standUpHooks(beats: readonly SummaryBeat[]) {
  return beats.filter(
    (beat, i) =>
      beat.projectFormat !== 'stand-up' &&
      beats[i - 1]?.projectId !== beat.projectId &&
      (beat.isHook || beats[i + 1]?.projectId !== beat.projectId) &&
      isHookDuration(beat.playback ? effMs(beat.playback) : beat.durationMs),
  );
}

export type SummarySelection =
  | { mode: 'projects'; projectIds: readonly string[] }
  | { mode: 'range'; startAt: number; endAt: number }
  | { mode: 'since-last' };

type SummaryWindow = { cutoffAt: number; lastSummaryCutoffAt: number | null };

/**
 * Half-open windows keep beats added in the cutoff's millisecond for the NEXT collection:
 * [last cutoff, this cutoff). Date-range end is also exclusive (the day after the last date).
 */
export function selectSummaryBeats(
  beats: readonly SummaryBeat[],
  selection: SummarySelection,
  { cutoffAt, lastSummaryCutoffAt }: SummaryWindow,
): SummaryBeat[] {
  if (!Number.isFinite(cutoffAt)) return [];
  if (selection.mode === 'range') {
    if (
      !Number.isFinite(selection.startAt) ||
      !Number.isFinite(selection.endAt) ||
      selection.startAt >= selection.endAt
    )
      return [];
    return beats.filter(
      (beat) =>
        beat.addedAt >= selection.startAt &&
        beat.addedAt < selection.endAt &&
        beat.addedAt < cutoffAt,
    );
  }
  if (selection.mode === 'since-last') {
    if (lastSummaryCutoffAt == null) return [];
    return beats.filter((beat) => beat.addedAt >= lastSummaryCutoffAt && beat.addedAt < cutoffAt);
  }
  const selected = new Set(selection.projectIds);
  return beats.filter((beat) => selected.has(beat.projectId) && beat.addedAt < cutoffAt);
}

let collecting = false;

/**
 * Freeze the window before any async work, stage independent copies of EVERY selected beat,
 * then insert its draft, beats, captions/transcripts and checkpoint in one synchronous commit.
 * Missing clips fail the collection, so the next window never silently loses uncopied work.
 * A process kill while staging can leave orphan media, but no rows or advanced checkpoint.
 */
export async function createSummary({
  name,
  selection,
  standUpHookIds,
}: {
  name: string;
  selection: SummarySelection;
  /** Supplying a list collects exactly these hooks, in the reviewed order. */
  standUpHookIds?: readonly string[];
}): Promise<{ draftId: string; beatCount: number }> {
  assertEditable();
  if (collecting) throw new Error('A summary is already being created.');
  collecting = true;
  const cutoffAt = Date.now();
  const draftId = Crypto.randomUUID();
  const prepared: PreparedClips[] = [];
  try {
    const [latest] = await (standUpHookIds ? latestStandUpQuery : latestSummaryQuery);
    const beats = await summaryBeatsQuery;
    const matches = selectSummaryBeats(standUpHookIds ? standUpHooks(beats) : beats, selection, {
      cutoffAt,
      lastSummaryCutoffAt: latest?.summaryCutoffAt ?? null,
    });
    let selected = matches;
    if (standUpHookIds) {
      const available = new Map(matches.map((beat) => [beat.segmentId, beat]));
      selected = standUpHookIds.map((id) => {
        const hook = available.get(id);
        if (!hook) throw new Error('A hook changed. Review your selection and try again.');
        available.delete(id);
        return hook;
      });
      if (selected.length === 0) throw new Error('Choose a hook for your stand-up.');
    }
    if (selected.length === 0) throw new Error('Choose at least one beat for your summary.');
    const byProject = new Map<string, string[]>();
    for (const beat of selected) {
      const ids = byProject.get(beat.projectId) ?? [];
      ids.push(beat.segmentId);
      byProject.set(beat.projectId, ids);
    }
    const narration: VoiceoverTake[] = [];
    for (const [projectId, ids] of byProject) {
      // Older caption edits lived on the merged video: move them onto source beats before the
      // same copy routine used by the recorder carries each beat's captions to the new project.
      await adoptMergedCaptionEdit(projectId);
      const source = standUpHookIds ? readProjectCutSource(projectId) : null;
      if (source) {
        const { openingHook, durationMs } = evaluateCut(source.segments);
        const single = source.segments.length === 1 && isHookDuration(durationMs);
        if (source.segments[0]?.id !== ids[0] || (!openingHook && !single))
          throw new Error('A hook changed. Review your selection and try again.');
      }
      const staged = await prepareClipsCopy(async () => draftId, projectId, ids);
      prepared.push(staged);
      if (staged.skipped > 0 || staged.copies.length !== ids.length)
        throw new Error('A selected beat is missing its video. Restore it or choose other beats.');
      if (source) {
        const [copy] = staged.copies;
        // Each project's source mute applies only to its hook. Preserve any staged picture hold.
        if (source.draft.sourceAudioMuted)
          copy.editState = mutedEdit({ ...source.segments[0], ...copy });
        const takes = await copyOpeningNarration(source, draftId, copy.id);
        for (const take of takes) narration.push({ ...take, sequence: narration.length + 1 });
      }
    }
    const copies = prepared.flatMap((p) => p.copies);
    const transcripts = prepared.flatMap((p) => p.transcripts);
    db.transaction((tx) => {
      tx.insert(drafts)
        .values({
          id: draftId,
          name: name.trim() || (standUpHookIds ? 'Stand-up' : 'Summary'),
          tutorFormat: standUpHookIds ? 'stand-up' : null,
          isSummary: true,
          summaryCutoffAt: cutoffAt,
          lastClipNumber: copies.length,
          createdAt: cutoffAt,
          lastModified: cutoffAt,
        })
        .run();
      // Stay under SQLite's lowest common parameter limit while retaining one atomic commit.
      const rows = copies.map((copy, order) => ({
        ...copy,
        // A stand-up has exactly one reviewed opening per source project.
        ...(standUpHookIds && {
          sourceDraftId: selected[order].projectId,
          sourceSegmentId: selected[order].segmentId,
        }),
        draftId,
        order,
        label: String(order + 1),
        addedAt: cutoffAt,
      }));
      for (let i = 0; i < rows.length; i += 40)
        tx.insert(segments)
          .values(rows.slice(i, i + 40))
          .run();
      for (const take of narration) tx.insert(voiceoverTakes).values(take).run();
      for (let i = 0; i < transcripts.length; i += 100)
        tx.insert(clipTranscripts)
          .values(transcripts.slice(i, i + 100))
          .run();
    });
    return { draftId, beatCount: copies.length };
  } catch (e) {
    for (const staged of prepared) staged.cleanup();
    deleteDraftDir(draftId);
    throw e;
  } finally {
    collecting = false;
  }
}
