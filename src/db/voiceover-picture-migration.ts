import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';

import { captureVoiceoverAnchor, EMPTY_VOICEOVER_ANCHOR } from '@/core/media/voiceover-placement';
import { historyPictureLineages, parsePersistedHistory } from './persisted-history';
import { drafts, segments, settings, voiceoverTakes } from './schema';

type Tx = Parameters<Parameters<ReturnType<typeof drizzle>['transaction']>[0]>[0];
const migrationKey = 'migration.voiceoverPicture.pending';

/** Bind the entire immutable recording, including source temporarily hidden by a correction. */
export function bindLegacyPicture(tx: Tx, draftId: string) {
  const rows = tx
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order))
    .all();
  const saved = tx
    .select({ history: drafts.undoHistory })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  // A damaged legacy checkpoint is already ignored by the editor. Its absence must not prevent
  // the active library from opening or cause unrelated clips sharing a file to acquire a lineage.
  let history = null;
  try {
    history = parsePersistedHistory(saved?.history, draftId);
  } catch {
    /* no usable ancestry */
  }
  const lineages = historyPictureLineages(history);
  for (const row of rows) {
    const lineage = lineages.get(row.id);
    if (lineage && row.voiceoverLineage == null) {
      row.voiceoverLineage = lineage;
      tx.update(segments).set({ voiceoverLineage: lineage }).where(eq(segments.id, row.id)).run();
    }
  }
  const recordings = tx
    .select()
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .all();
  for (const take of recordings) {
    if (take.pictureAnchor != null) continue;
    // Even an absent picture is a completed binding. Later footage cannot acquire the old audio.
    const anchor = captureVoiceoverAnchor(take, rows) ?? EMPTY_VOICEOVER_ANCHOR;
    tx.update(voiceoverTakes)
      .set({ pictureAnchor: anchor })
      .where(eq(voiceoverTakes.id, take.id))
      .run();
  }
}

/** The SQL migration marks older libraries in their own database. Bind before permitting edits;
 * a failed transaction retains the marker so a restart retries against the same picture. */
export function finishVoiceoverPictureMigration(conn: SQLiteDatabase) {
  const db = drizzle(conn);
  if (!db.select({ key: settings.key }).from(settings).where(eq(settings.key, migrationKey)).get())
    return;
  db.transaction((tx) => {
    for (const draft of tx.select({ id: drafts.id }).from(drafts).all())
      bindLegacyPicture(tx, draft.id);
    tx.delete(settings).where(eq(settings.key, migrationKey)).run();
  });
}
