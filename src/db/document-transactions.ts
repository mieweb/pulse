import { getTableColumns } from 'drizzle-orm';
import type { SQLiteDatabase } from 'expo-sqlite';

import { drafts, segments } from './schema';

type Finish = (committed: boolean) => void;
export type OnDocumentFinish = (cleanup: Finish) => void;

type Writer = {
  write: (draftId: string, onFinish: OnDocumentFinish) => void;
  detach?: (draftId: string) => Promise<void>;
  transaction: boolean;
  projecting: boolean;
};

const writers = new WeakMap<SQLiteDatabase, Writer>();

export function hasDocumentWriter(conn: SQLiteDatabase) {
  return writers.has(conn);
}

/** A room link can be released without any of the editor rows changing. */
export function detachDocument(conn: SQLiteDatabase, draftId: string) {
  return writers.get(conn)?.detach?.(draftId);
}

// A TEMP trigger sees cascades, upserts and rows changed by bulk statements. Its changes
// roll back with the originating statement or savepoint. The gate keeps raw maintenance
// writes and incoming document projections out of the next editor transaction.
const owners = {
  drafts: 'row.id',
  segments: 'row.draft_id',
  clip_transcripts: 'draft_id FROM segments WHERE id = row.segment_id',
  draft_transcripts: 'row.draft_id',
  voiceover_takes: 'row.draft_id',
};

// Upload jobs, host routing, export caches and generated covers never change the cut.
const updateColumns: Record<string, string> = {
  drafts: [
    drafts.id,
    drafts.name,
    drafts.description,
    drafts.descriptionGenerated,
    drafts.titleCard,
    drafts.isSummary,
    drafts.summaryCutoffAt,
    drafts.tutorFormat,
    drafts.captionY,
    drafts.burnCaptions,
    drafts.captionsOff,
    drafts.sourceAudioMuted,
    drafts.voiceoverMuted,
    drafts.lastClipNumber,
    drafts.createdAt,
    drafts.undoHistory,
  ]
    .map((column) => column.name)
    .join(', '),
  segments: Object.values(getTableColumns(segments))
    .filter((column) => column !== segments.thumbnail)
    .map((column) => column.name)
    .join(', '),
};

const documentTables = new RegExp(`\\b(?:${Object.keys(owners).join('|')})\\b`, 'i');

const triggers = Object.entries(owners).flatMap(([table, owner]) =>
  ['insert', 'update', 'delete'].map((operation) => {
    const rows = operation === 'update' ? ['old', 'new'] : [operation === 'delete' ? 'old' : 'new'];
    const columns =
      operation === 'update' && updateColumns[table] ? ' OF ' + updateColumns[table] : '';
    // An outer UPSERT can override a trigger's INSERT OR IGNORE.
    const record = rows.map(
      (row) =>
        `INSERT INTO pulse_document_dirty SELECT ${owner.replace('row.', row + '.')} ON CONFLICT DO NOTHING;`,
    );
    return `CREATE TEMP TRIGGER IF NOT EXISTS pulse_document_${table}_${operation}
      AFTER ${operation}${columns} ON main.${table} WHEN EXISTS (SELECT 1 FROM pulse_document_gate)
      BEGIN ${record.join(' ')} END;`;
  }),
);

/** Install after migration. The synchronous writer reads the final rows, including deletions,
 * before SQLite commits. Throwing from it aborts the transaction. */
export function installDocumentWriter(
  conn: SQLiteDatabase,
  write: Writer['write'],
  detach?: Writer['detach'],
): () => void {
  conn.execSync(`
    CREATE TEMP TABLE IF NOT EXISTS pulse_document_dirty(id TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TABLE IF NOT EXISTS pulse_document_gate(active INTEGER PRIMARY KEY) WITHOUT ROWID;
    ${triggers.join('\n')}
  `);
  const writer = { write, detach, transaction: false, projecting: false };
  writers.set(conn, writer);
  return () => {
    if (writers.get(conn) === writer) writers.delete(conn);
  };
}

const enable = 'INSERT INTO pulse_document_gate VALUES (1)';
const disable = 'DELETE FROM pulse_document_gate';

/** Run only the synchronous SQL projection here. Peers have already published these edits. */
export function withDocumentProjection<T>(conn: SQLiteDatabase, work: () => T): T {
  const writer = writers.get(conn);
  if (!writer || writer.projecting) return work();
  if (writer.transaction) conn.execSync(disable);
  writer.projecting = true;
  try {
    return work();
  } finally {
    writer.projecting = false;
    if (writer.transaction) conn.execSync(enable);
  }
}

function finish(callbacks: Finish[], committed: boolean) {
  for (const callback of callbacks) {
    try {
      callback(committed);
    } catch (error) {
      // SQL has settled. A failed cleanup leaves the original document for recovery.
      console.warn('[documents] could not finish document cleanup', error);
    }
  }
}

function flush(conn: SQLiteDatabase, writer: Writer, callbacks: Finish[]) {
  // The writer may save a checkpoint in local_settings on this same connection.
  conn.execSync(disable);
  const ids = conn.getAllSync<{ id: string }>('SELECT id FROM pulse_document_dirty');
  if (ids.length) conn.execSync('DELETE FROM pulse_document_dirty');
  writer.projecting = true;
  try {
    for (const { id } of ids) writer.write(id, (callback) => callbacks.push(callback));
  } finally {
    writer.projecting = false;
  }
}

function execute<T>(conn: SQLiteDatabase, boundary: string | undefined, run: () => T): T {
  const writer = writers.get(conn);
  if (!writer || writer.projecting) return run();
  if (boundary === 'begin') {
    const result = run();
    try {
      conn.execSync(enable);
      writer.transaction = true;
    } catch (error) {
      // Drizzle issues BEGIN before entering its try/rollback block.
      conn.execSync('ROLLBACK');
      throw error;
    }
    return result;
  }
  if (boundary === 'commit' || boundary === 'end') {
    const callbacks: Finish[] = [];
    try {
      flush(conn, writer, callbacks);
      const result = run();
      writer.transaction = false;
      finish(callbacks, true);
      return result;
    } catch (error) {
      finish(callbacks, false);
      throw error;
    }
  }
  if (boundary === 'rollback') {
    writer.transaction = false;
    return run();
  }
  if (writer.transaction) return run();

  // A standalone .run() or awaited update has no surrounding Drizzle transaction.
  let result!: T;
  const callbacks: Finish[] = [];
  try {
    conn.withTransactionSync(() => {
      writer.transaction = true;
      try {
        conn.execSync(enable);
        result = run();
        flush(conn, writer, callbacks);
      } finally {
        writer.transaction = false;
      }
    });
  } catch (error) {
    finish(callbacks, false);
    throw error;
  }
  finish(callbacks, true);
  return result;
}

/** Only Drizzle's synchronous prepared statements use this adapter. Leave Expo's connection
 * intact for backups, migrations, and native APIs. Drizzle uses both execution methods for
 * writes, depending on whether it maps RETURNING columns. */
export function documentConnection(conn: SQLiteDatabase): SQLiteDatabase {
  return new Proxy(conn, {
    get(target, key) {
      if (key !== 'prepareSync') return Reflect.get(target, key);
      return (query: string) => {
        const statement = target.prepareSync(query);
        const sql = query.trimStart();
        // Drizzle's nested transactions use SAVEPOINT/ROLLBACK TO/RELEASE. SQLite itself
        // restores the dirty set on those boundaries. Only the outer COMMIT publishes it.
        const boundary = /^(begin|commit|end|rollback(?!\s+to\b))\b/i.exec(sql)?.[1].toLowerCase();
        if (
          !boundary &&
          (!/^(insert|update|delete|replace|with)\b/i.test(sql) || !documentTables.test(sql))
        )
          return statement;
        return new Proxy(statement, {
          get(stmt, method) {
            if (method !== 'executeSync' && method !== 'executeForRawResultSync')
              return Reflect.get(stmt, method);
            return (...args: unknown[]) =>
              execute(conn, boundary, () => {
                const result = Reflect.apply(stmt[method], stmt, args);
                if (!writers.has(conn) || !/\breturning\b/i.test(sql)) return result;
                // Expo leaves the write cursor open on the first row. Drain it before COMMIT.
                const rows = result.getAllSync();
                return { ...result, getAllSync: () => rows, getFirstSync: () => rows[0] ?? null };
              });
          },
        });
      };
    },
  });
}
