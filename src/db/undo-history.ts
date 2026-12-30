import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';

import { drafts, segments } from './schema';
import {
  assertHistoryOwnership,
  type HistoryOwners,
  historyOwnedClipIds,
  parsePersistedHistory,
} from './persisted-history';

/** Live rows and dormant replay rows own IDs; conflicting ownership is always invalid. */
export function historyOwners(conn: SQLiteDatabase): HistoryOwners {
  const owners = new Map(
    conn
      .getAllSync<{ id: string; draftId: string }>('SELECT id, draft_id AS draftId FROM segments')
      .map((row) => [row.id, row.draftId]),
  );
  let narration = false;
  for (const row of conn.getAllSync<{ id: string; history: string | null }>(
    'SELECT id, undo_history AS history FROM drafts',
  )) {
    try {
      const history = parsePersistedHistory(row.history, row.id);
      if (!history) continue;
      narration ||= [...history.past, ...history.future].some(
        (s) => s.kind === 'narrationCaption' || (s.kind === 'added' && s.legacyAnchors),
      );
      for (const id of historyOwnedClipIds(history)) {
        const owner = owners.get(id);
        owners.set(id, owner !== undefined && owner !== row.id ? '' : row.id);
      }
    } catch {
      /* An unreadable unrelated draft cannot supply trusted dormant identities. */
    }
  }
  const takes = new Map<string, { draftId: string; filename: string }>();
  // Backups from before voiceover have no takes table and no narration receipts.
  if (narration)
    for (const row of conn.getAllSync<{ id: string; draftId: string; filename: string }>(
      'SELECT id,draft_id AS draftId,filename FROM voiceover_takes',
    ))
      takes.set(row.id, row);
  return { clips: owners, takes };
}

/** Validate every library checkpoint before a backup can replace current user data. */
export function assertLibraryHistoryOwnership(conn: SQLiteDatabase): void {
  const owners = historyOwners(conn);
  for (const row of conn.getAllSync<{ id: string; history: string | null }>(
    'SELECT id, undo_history AS history FROM drafts',
  )) {
    const history = parsePersistedHistory(row.history, row.id);
    if (history) assertHistoryOwnership(history, row.id, owners);
  }
}

export function checkpointForRows(
  captionY: unknown,
  rows: readonly Record<string, unknown>[],
): string {
  return JSON.stringify([
    captionY ?? null,
    [...rows]
      .sort((a, b) => Number(a.order) - Number(b.order))
      .map((r) => ({
        id: r.id,
        order: r.order,
        originalFilename: r.originalFilename,
        durationMs: r.durationMs,
        editedFilename: r.editedFilename ?? null,
        editedDurationMs: r.editedDurationMs ?? null,
        editState: r.editState ?? null,
        captionEdit: r.captionEdit ?? null,
        // Keep pre-tutor checkpoints byte-for-byte valid when no hook was designated.
        ...(r.isHook === true && { isHook: true }),
      })),
  ]);
}

/**
 * The authoritative state a saved stack belongs to. Derived covers and background transcripts
 * may finish later without changing an edit. Store the exact value rather than a lossy hash.
 * A kill between an ordinary queued edit and its checkpoint leaves the old checkpoint unusable,
 * never an undo stack paired with different rows. Addition undo/redo save inside their transaction.
 */
export function historyCheckpoint(
  conn: SQLiteDatabase,
  draftId: string,
  hasHookColumn = true,
): string {
  const d = drizzle(conn);
  const draft = d
    .select({ captionY: drafts.captionY })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  const clips = d
    .select({
      id: segments.id,
      order: segments.order,
      originalFilename: segments.originalFilename,
      durationMs: segments.durationMs,
      editedFilename: segments.editedFilename,
      editedDurationMs: segments.editedDurationMs,
      editState: segments.editState,
      captionEdit: segments.captionEdit,
      ...(hasHookColumn && { isHook: segments.isHook }),
    })
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order))
    .all();
  return checkpointForRows(draft?.captionY, clips);
}
