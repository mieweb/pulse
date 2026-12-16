import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'yaml';

import { type Manifest, Replica } from './replica.fixture';

// One disposable database per synthetic library. A beat can exist without a local file,
// and files can exist without beats. Neither side needs to manufacture the other.
function newCatalog() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT, revision TEXT, path TEXT UNIQUE);
    CREATE TABLE beats (
      project TEXT REFERENCES projects(id), id TEXT, title TEXT, durationMs INTEGER,
      source TEXT, PRIMARY KEY (project, id)
    );
    CREATE TABLE files (path TEXT PRIMARY KEY, extension TEXT, bytes INTEGER, modified REAL);
  `);
  return db;
}

// Only this fixture uses a fixed asset layout. A basename alone never identifies a recording.
const sourcePath = (assetId: string) => join('media', assetId, 'source.mov');

function rebuild(db: DatabaseSync, root: string) {
  const project = db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)');
  const beat = db.prepare('INSERT INTO beats VALUES (?, ?, ?, ?, ?)');
  const file = db.prepare('INSERT INTO files VALUES (?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM beats; DELETE FROM projects; DELETE FROM files');
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      const local = relative(root, path);
      const { size, mtimeMs } = statSync(path);
      file.run(local, extname(path), size, mtimeMs);
      if (entry.name !== 'pulse.yaml') continue;
      const manifest: Manifest = parse(readFileSync(path, 'utf8'));
      project.run(manifest.id, manifest.title, manifest.revision, local);
      for (const b of manifest.beats) {
        beat.run(manifest.id, b.id, b.title, b.durationMs, sourcePath(b.assetId));
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    // A failed scan must not tell the library that previously visible files disappeared.
    db.exec('ROLLBACK');
    throw error;
  }
}

function listings(db: DatabaseSync) {
  return {
    beats: db
      .prepare(
        `
      SELECT p.title AS project, b.id, f.path AS localFile
      FROM beats b JOIN projects p ON b.project = p.id
      LEFT JOIN files f ON f.path = b.source ORDER BY p.title, b.id
    `,
      )
      .all(),
    files: db
      .prepare(
        `
      SELECT f.path, COUNT(b.id) AS uses FROM files f
      LEFT JOIN beats b ON b.source = f.path GROUP BY f.path ORDER BY f.path
    `,
      )
      .all(),
  };
}

describe('rebuildable library catalog', () => {
  let root: string;
  let db: DatabaseSync;
  let interview: Replica;
  const shared = sourcePath('asset-A');
  const first = join('interviews', 'day-1', 'pulse.yaml');
  const second = join('highlights', 'pulse.yaml');
  const drop = (path: string, content: string | Uint8Array) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };

  function saveProject(path: string, replica: Replica) {
    const { yaml, files } = replica.save();
    for (const [key, bytes] of files) drop(join(dirname(path), 'history', key), bytes);
    drop(path, yaml);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pulse-catalog-'));
    db = newCatalog();
    interview = Replica.seed('p1', 'Interview', ['A', 'B']);
    saveProject(first, interview);
    saveProject(second, Replica.seed('p2', 'Highlights', ['A']));
    drop(shared, 'one synthetic recording');
    rebuild(db, root);
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('finds shared, missing and unreferenced media after the entire cache is lost', () => {
    const loose = join('incoming', 'day-2', 'source.mov');
    drop(loose, 'a different recording with the same basename');
    rebuild(db, root);
    const before = listings(db);
    expect(before.beats).toEqual([
      { project: 'Highlights', id: 'A', localFile: shared },
      { project: 'Interview', id: 'A', localFile: shared },
      { project: 'Interview', id: 'B', localFile: null },
    ]);
    expect(before.files).toEqual(
      expect.arrayContaining([
        { path: second, uses: 0 },
        { path: loose, uses: 0 },
        { path: first, uses: 0 },
        { path: shared, uses: 2 },
      ]),
    );
    expect(before.files).toHaveLength(6); // Includes both history files.
    db.close();
    db = newCatalog();
    rebuild(db, root);
    expect(listings(db)).toEqual(before);
  });

  it('refreshes paths without editing either Pulse or guessing a new media link', () => {
    const originals = [first, second].map((p) => readFileSync(join(root, p)));
    const moved = join('incoming', 'source.mov');
    const removed = join('unrelated', 'source.mov');
    mkdirSync(dirname(join(root, moved)));
    drop(removed, 'temporary');
    rebuild(db, root);
    rmSync(join(root, removed));
    renameSync(join(root, shared), join(root, moved));
    rebuild(db, root);
    const refreshed = listings(db);
    expect(refreshed.beats).toHaveLength(3);
    expect(refreshed.beats.every((b) => b.localFile === null)).toBe(true);
    expect(refreshed.files.filter((f) => extname(String(f.path)) === '.mov')).toEqual([
      { path: moved, uses: 0 },
    ]);
    expect([first, second].map((p) => readFileSync(join(root, p)))).toEqual(originals);
    db.close();
    db = newCatalog();
    rebuild(db, root);
    expect(listings(db)).toEqual(refreshed);
  });

  it('reopens an offline edit from disk with no catalog and restores the correct listing', () => {
    interview.rename('A', 'Arrival');
    saveProject(first, interview); // Simulate stopping after document save, before index refresh.
    const title = () => db.prepare("SELECT title FROM beats WHERE project='p1' AND id='A'").get();
    expect(title()).toEqual({ title: 'A' });
    db.close();
    db = newCatalog();

    const history = join(root, dirname(first), 'history');
    const reopened = Replica.open({
      yaml: readFileSync(join(root, first), 'utf8'),
      files: new Map(readdirSync(history).map((key) => [key, readFileSync(join(history, key))])),
    });
    expect(reopened.beat('A').title).toBe('Arrival');
    expect(reopened.pending).toEqual(interview.pending);
    rebuild(db, root);
    expect(title()).toEqual({ title: 'Arrival' });
  });

  it('retains the previous listing if a scan cannot complete', () => {
    const before = listings(db);
    drop(join('copying', 'pulse.yaml'), 'beats: [');
    expect(() => rebuild(db, root)).toThrow();
    expect(listings(db)).toEqual(before);
    expect(() => rebuild(db, join(root, 'offline'))).toThrow();
    expect(listings(db)).toEqual(before);
  });
});
