import type { SQLiteDatabase } from 'expo-sqlite';

import { MAX_VOICEOVER_RATE } from '@/core/media/voiceover-timing';
import { validVoiceoverAnchor } from '@/core/media/voiceover-placement';

type Row = Record<string, unknown>;

/** Check saved rates and replay the trim receipts backwards before accepting an archive. */
export function checkVoiceoverCorrections(rows: Row[], carried: ReadonlyMap<string, number>) {
  const byDraft = new Map<unknown, Map<number, Row>>();
  for (const row of rows) {
    if (
      row.pictureAnchor != null &&
      (typeof row.pictureAnchor !== 'string' || !validVoiceoverAnchor(row.pictureAnchor))
    ) {
      throw new Error('Invalid saved narration picture anchor.');
    }
    const rate = row.playbackRate ?? 1;
    if (
      typeof rate !== 'number' ||
      !Number.isFinite(rate) ||
      rate < 1 ||
      rate > MAX_VOICEOVER_RATE
    ) {
      throw new Error('Invalid saved narration timing.');
    }
    let takes = byDraft.get(row.draftId);
    if (!takes) byDraft.set(row.draftId, (takes = new Map()));
    takes.set(row.sequence as number, row);
  }
  for (const takes of byDraft.values()) {
    const ends = new Map([...takes].map(([seq, row]) => [seq, row.trimEndMs as number]));
    for (const [seq, row] of [...takes].sort(([a], [b]) => b - a)) {
      if (row.replacedSequence == null && row.replacedTrimEndMs == null) continue;
      const priorSeq = row.replacedSequence as number;
      const target = takes.get(priorSeq);
      const restored = row.replacedTrimEndMs;
      if (
        !target ||
        !carried.has(row.filename as string) ||
        !carried.has(target.filename as string) ||
        priorSeq >= seq ||
        typeof restored !== 'number' ||
        !Number.isFinite(restored) ||
        restored <= ends.get(priorSeq)! ||
        restored > (target.durationMs as number)
      )
        throw new Error('Invalid saved narration timing.');
      ends.set(priorSeq, restored);
    }
  }
}

/** Backups before migration 0025 have no correction receipts. Inspect only supported columns. */
export function checkLibraryVoiceoverCorrections(
  conn: SQLiteDatabase,
  carried: ReadonlyMap<string, number>,
) {
  const columns = conn
    .getAllSync<{ name: string }>('PRAGMA table_info(voiceover_takes)')
    .map((c) => c.name);
  if (!columns.includes('replaced_sequence')) return;
  const rows = conn.getAllSync<Row>(`SELECT draft_id AS draftId, sequence, filename,
    ${columns.includes('picture_anchor') ? 'picture_anchor' : 'NULL'} AS pictureAnchor,
    playback_rate AS playbackRate, duration_ms AS durationMs, trim_end_ms AS trimEndMs,
    replaced_sequence AS replacedSequence, replaced_trim_end_ms AS replacedTrimEndMs FROM voiceover_takes`);
  checkVoiceoverCorrections(rows, carried);
}
