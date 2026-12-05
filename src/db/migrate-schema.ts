import { drizzle } from 'drizzle-orm/expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import type { SQLiteDatabase } from 'expo-sqlite';

import migrations from '../../drizzle/migrations';
import { CALLOUT_PREVIEW_SCHEMA_VERSION, schemaVersion } from './project';

/** The same migration plan verifies staged backups and upgrades live libraries. */
export async function migrateSchema(conn: SQLiteDatabase): Promise<void> {
  // Drizzle selects pending migrations by timestamp. The iPhone preview's callout migration
  // falls between main's 0030 and 0031, so it already has the 0031 columns and missed 0030.
  const plan =
    schemaVersion(conn) === CALLOUT_PREVIEW_SCHEMA_VERSION
      ? {
          ...migrations,
          migrations: { ...migrations.migrations, m0031: migrations.migrations.m0030 },
        }
      : migrations;
  await migrate(drizzle(conn), plan);
}
