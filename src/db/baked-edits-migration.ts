import { and, eq, inArray, isNotNull } from 'drizzle-orm';

import { dropHistoryFiles } from './drafts';
import { editTimelineMs, originalVoiceoverLineage } from '@/utils/segment-window';
import { anchoredPictureLineages } from '@/core/media/voiceover-placement';
import { parsePersistedHistory } from './persisted-history';
import { db } from './client';
import type { DataMigration } from './data-migrations';
import { drafts, segments, voiceoverTakes } from './schema';

type BakedRow = {
  id: string;
  editedFilename: string;
  editState: string;
  uploadStatus: string | null;
};

/**
 * Which clips can drop their baked file: edited before edits became settings-only, so they carry
 * both the baked `editedFilename` and the `editState` that produced it. The settings alone now
 * render the same clip (preview live, export in the merge). A draft mid-upload is deferred — it's
 * locked (see `assertNotUploading`) until the launch check fails the upload a kill left behind.
 */
export function planBakedEditDrops(rows: readonly BakedRow[]): {
  drops: { id: string; editedFilename: string; editedDurationMs: number }[];
  deferred: number;
} {
  const drops: { id: string; editedFilename: string; editedDurationMs: number }[] = [];
  let deferred = 0;
  for (const row of rows) {
    if (row.uploadStatus === 'uploading') {
      deferred++;
      continue;
    }
    // An unusable state can't reproduce the edit — keep the baked file (plays as legacy).
    const editedDurationMs = editTimelineMs(row.editState);
    if (editedDurationMs == null) continue;
    drops.push({ id: row.id, editedFilename: row.editedFilename, editedDurationMs });
  }
  return { drops, deferred };
}

/**
 * One-shot: clips edited while edits were still baked into files keep only their settings.
 * Idempotent — the row is cleared before its file is deleted, so a re-run after a crash finds
 * nothing left to do for it. Deferred (uploading) drafts make the task throw after the rest are
 * done, so it retries on the next launch.
 */
export const dropBakedEdits: DataMigration = {
  id: 'drop-baked-edits',
  async run() {
    const rows = await db
      .select({
        id: segments.id,
        draftId: segments.draftId,
        voiceoverLineage: segments.voiceoverLineage,
        editedFilename: segments.editedFilename,
        originalFilename: segments.originalFilename,
        callouts: segments.callouts,
        editState: segments.editState,
        uploadStatus: drafts.uploadStatus,
      })
      .from(segments)
      .innerJoin(drafts, eq(drafts.id, segments.draftId))
      .where(and(isNotNull(segments.editedFilename), isNotNull(segments.editState)));
    if (!rows.length) return;
    // This cleanup can retry after upgrade or restore. A source-clock anchor made against
    // the baked movie still needs that movie; silently swapping in a different clock would
    // move or hide its recording even though the person never changed the picture.
    const anchored = new Map<string, Set<string>>();
    const recordings = db
      .select({ draftId: voiceoverTakes.draftId, anchor: voiceoverTakes.pictureAnchor })
      .from(voiceoverTakes)
      .where(
        and(
          isNotNull(voiceoverTakes.pictureAnchor),
          inArray(
            voiceoverTakes.draftId,
            db
              .select({ id: segments.draftId })
              .from(segments)
              .where(isNotNull(segments.editedFilename)),
          ),
        ),
      )
      .all();
    for (const take of recordings) {
      const clocks = anchored.get(take.draftId) ?? new Set<string>();
      for (const lineage of anchoredPictureLineages(take.anchor)) clocks.add(lineage);
      anchored.set(take.draftId, clocks);
    }
    // A visible or undoable callout needs the same source clock as an anchored take.
    const calloutOwners = new Map<string, Set<string> | null>();
    const eligible = rows.filter((row) => {
      if (row.callouts || anchored.get(row.draftId)?.has(row.voiceoverLineage ?? row.id))
        return false;
      if (!calloutOwners.has(row.draftId)) {
        const stored = db
          .select({ value: drafts.undoHistory })
          .from(drafts)
          .where(eq(drafts.id, row.draftId))
          .get();
        try {
          const history = parsePersistedHistory(stored?.value, row.draftId);
          const steps = history ? [...history.past, ...history.future] : [];
          calloutOwners.set(
            row.draftId,
            new Set(steps.flatMap((s) => (s.kind === 'callout' ? [s.clipId] : []))),
          );
        } catch {
          calloutOwners.set(row.draftId, null); // Preserve the recovery input.
        }
      }
      return calloutOwners.get(row.draftId)?.has(row.id) === false;
    });
    const { drops, deferred } = planBakedEditDrops(eligible as BakedRow[]);
    const clocks = new Map(eligible.map((row) => [row.id, originalVoiceoverLineage(row)]));
    for (const drop of drops) {
      await db
        .update(segments)
        .set({
          editedFilename: null,
          editedDurationMs: drop.editedDurationMs,
          voiceoverLineage: clocks.get(drop.id),
        })
        .where(eq(segments.id, drop.id));
      await dropHistoryFiles([drop.editedFilename]);
    }
    if (deferred > 0) {
      throw new Error(`${deferred} edited clip(s) are in a draft that is uploading`);
    }
  },
};
