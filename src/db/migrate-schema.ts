import { drizzle } from 'drizzle-orm/expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import type { SQLiteDatabase } from 'expo-sqlite';

import migrations from '../../drizzle/migrations';
import { migrateIndividualMutes } from './individual-mutes';
import {
  BEAT_TITLES_PREVIEW_SCHEMA_VERSION,
  CALLOUT_PREVIEW_SCHEMA_VERSION,
  TITLE_CARD_PREVIEW_SCHEMA_VERSION,
  schemaVersion,
} from './project';

// The endpoint preview shipped its own 0035 just after the timestamp of main's stabilization
// migration. An intervening build can already have run 0036 and 0037, so check the journal
// for the skipped migration even when the preview is no longer its last entry.
const endpointPreviewVersion = 1796979139665;
function repairEndpointPreview(conn: SQLiteDatabase, version: number | null): void {
  if (version == null || version < endpointPreviewVersion) return;
  const stabilizationVersion = migrations.journal.entries[35].when;
  conn.withTransactionSync(() => {
    const missed = conn.getFirstSync(
      `SELECT 1 FROM __drizzle_migrations WHERE created_at = ?
       AND NOT EXISTS (SELECT 1 FROM __drizzle_migrations WHERE created_at = ?)`,
      endpointPreviewVersion,
      stabilizationVersion,
    );
    if (!missed) return;
    const columns = conn.getAllSync<{ name: string }>('PRAGMA table_info(segments)');
    for (const name of ['stabilization_source', 'stabilization']) {
      if (!columns.some((column) => column.name === name)) {
        conn.execSync(`ALTER TABLE segments ADD COLUMN ${name} text`);
      }
    }
    conn.runSync(
      "INSERT INTO __drizzle_migrations(hash,created_at) VALUES('',?)",
      stabilizationVersion,
    );
  });
}

/** The same migration plan verifies staged backups and upgrades live libraries. */
export async function migrateSchema(conn: SQLiteDatabase): Promise<void> {
  const version = schemaVersion(conn);
  repairEndpointPreview(conn, version);
  const sql = { ...migrations.migrations };
  if (version === CALLOUT_PREVIEW_SCHEMA_VERSION) {
    // The callout preview falls between main's 0030 and 0031. It already has 0031 and missed 0030.
    sql.m0031 = sql.m0030;
  } else if (version === BEAT_TITLES_PREVIEW_SCHEMA_VERSION) {
    // The title preview timestamp is later than main's 0032/0033. Drizzle will only run 0034.
    // A library opened by the preview may already have either column from its previous build.
    const columns = conn.getAllSync<{ name: string }>('PRAGMA table_info(segments)');
    const repair = ['SELECT title FROM segments LIMIT 0'];
    if (!columns.some((c) => c.name === 'still_image')) repair.push(sql.m0032);
    if (!columns.some((c) => c.name === 'hold_end_ms')) repair.push(sql.m0033);
    sql.m0034 = repair.join('\n--> statement-breakpoint\n');
  } else if (version === TITLE_CARD_PREVIEW_SCHEMA_VERSION) {
    // The preview already added title_card. Its timestamp skips Tutor's 0038, which
    // the library only has if it ran the Tutor build before the title-card preview.
    const hasTutor = conn.getFirstSync(
      "SELECT 1 FROM pragma_table_info('drafts') WHERE name = 'tutor_format'",
    );
    sql.m0039 = hasTutor ? 'SELECT title_card FROM drafts LIMIT 0' : sql.m0038;
  }
  const db = drizzle(conn);
  await migrate(db, { ...migrations, migrations: sql });
  db.transaction((tx) => migrateIndividualMutes(tx));
}
