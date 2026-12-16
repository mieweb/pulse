import { deleteDatabaseSync, openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';

import { cacheDir } from '@/utils/storage-root';

import type { Catalog, CatalogAsset, CatalogBeat, CatalogFile, CatalogProject } from './catalog';

// A separate SQLite file in this namespace's caches. Version the filename instead of migrating
// a derived index. No handle to the live library is accepted here.
const name = 'pulse-library-catalog-v1.db';
const folder = () =>
  cacheDir()
    .uri.replace(/^file:\/\//, '')
    .replace(/\/+$/, '');

function usingCache<T>(action: (db: SQLiteDatabase) => T): T {
  const db = openDatabaseSync(name, { useNewConnection: true }, folder());
  try {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS beats (project TEXT, id TEXT, summary TEXT NOT NULL, PRIMARY KEY(project, id));
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS unavailable (path TEXT PRIMARY KEY);
    `);
    return action(db);
  } finally {
    db.closeSync();
  }
}

function validAssets(assets: readonly CatalogAsset[]) {
  return (
    Array.isArray(assets) &&
    assets.every(
      (asset) =>
        typeof asset?.id === 'string' && (asset.path === null || typeof asset.path === 'string'),
    )
  );
}

export function readCache(): Catalog | null {
  try {
    return usingCache((db) => {
      const projects = new Map<string, CatalogProject & { beats: CatalogBeat[] }>();
      for (const { id, summary } of db.getAllSync<{ id: string; summary: string }>(
        'SELECT id, summary FROM projects ORDER BY rowid',
      )) {
        const row: CatalogProject = JSON.parse(summary);
        if (
          row.id !== id ||
          typeof row.title !== 'string' ||
          typeof row.location !== 'string' ||
          typeof row.revision !== 'string' ||
          !validAssets(row.assets ?? [])
        )
          throw new Error('Invalid cached project');
        projects.set(id, { ...row, beats: [] });
      }
      for (const { project, id, summary } of db.getAllSync<{
        project: string;
        id: string;
        summary: string;
      }>('SELECT project, id, summary FROM beats ORDER BY rowid')) {
        const beat: CatalogBeat = JSON.parse(summary);
        if (
          beat.id !== id ||
          typeof beat.title !== 'string' ||
          !Number.isFinite(beat.durationMs) ||
          !validAssets(beat.assets)
        )
          throw new Error('Invalid cached beat');
        projects.get(project)!.beats.push(beat);
      }
      const files = db.getAllSync<{ path: string; summary: string }>(
        'SELECT path, summary FROM files ORDER BY rowid',
      );
      return {
        projects: Array.from(projects.values()),
        files: files.map(({ path, summary }) => {
          const file: CatalogFile = JSON.parse(summary);
          if (
            file.path !== path ||
            typeof file.type !== 'string' ||
            (file.modified !== null && !Number.isFinite(file.modified)) ||
            (file.size !== null && !Number.isFinite(file.size))
          )
            throw new Error('Invalid cached file');
          return file;
        }),
        unknown: db
          .getAllSync<{ path: string }>('SELECT path FROM unavailable ORDER BY path')
          .map((r) => r.path),
      };
    });
  } catch {
    // An unreadable index must never block a fresh scan or trigger library recovery.
    try {
      deleteDatabaseSync(name, folder());
    } catch {
      // Caches may themselves be unavailable. Browsing can still use an in-memory scan.
    }
    return null;
  }
}

/** Publish only a complete scan. Batch each collection in SQLite, without one bridge call per row. */
export function writeCache(catalog: Catalog) {
  usingCache((db) => {
    const projects = JSON.stringify(catalog.projects);
    db.withTransactionSync(() => {
      db.execSync(
        'DELETE FROM projects; DELETE FROM beats; DELETE FROM files; DELETE FROM unavailable;',
      );
      db.runSync(
        "INSERT INTO projects SELECT json_extract(value,'$.id'), json_remove(value,'$.beats') FROM json_each(?)",
        projects,
      );
      db.runSync(
        `INSERT INTO beats SELECT json_extract(p.value,'$.id'), json_extract(b.value,'$.id'), b.value
         FROM json_each(?) AS p, json_each(p.value,'$.beats') AS b`,
        projects,
      );
      db.runSync(
        "INSERT INTO files SELECT json_extract(value,'$.path'), value FROM json_each(?)",
        JSON.stringify(catalog.files),
      );
      db.runSync(
        'INSERT INTO unavailable SELECT value FROM json_each(?)',
        JSON.stringify(catalog.unknown),
      );
    });
  });
}
