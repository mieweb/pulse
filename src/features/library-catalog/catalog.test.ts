import { beforeEach, expect, it, jest } from '@jest/globals';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { fileA, fileB, mic } from '@/test-support/project-cut-fixture';
import { Directory, env, md5Calls } from '@/test-support/expo-fs-node';
import { db, expoDb } from '@/db/client';
import { drafts, segments } from '@/db/schema';

import { readCache, writeCache } from './cache';
import { browse, type Catalog, type CatalogSource } from './catalog';
import { discover } from './discovery';
import { currentProjects } from './source';

beforeEach(() => {
  env.cacheDir = join(env.docDir, 'cache');
  md5Calls.length = 0;
});

function put(path: string) {
  const filename = join(env.docDir, path);
  mkdirSync(dirname(filename), { recursive: true });
  writeFileSync(filename, path);
}

async function scan(source: CatalogSource = currentProjects, previous: Catalog | null = null) {
  const snapshot = await discover(source, previous, new AbortController().signal);
  if (!snapshot) throw new Error('Unexpected cancellation');
  return snapshot;
}

it('indexes only active library media and named fields using a read-only live connection', async () => {
  db.update(drafts).set({ contextJson: 'private host', uploadServer: 'private server' }).run();
  db.insert(drafts).values({ id: 'second', name: 'Other' }).run();
  db.insert(segments)
    .values({
      draftId: 'second',
      id: 'c',
      title: 'Arrival',
      order: 0,
      durationMs: 5000,
      holdEndMs: 200,
      originalFilename: fileA,
      stillImage: 'drafts/second/photo.jpg',
    })
    .run();
  put('drafts/second/photo.jpg');
  put('logs/private.log');
  put('drafts/second/working/pulse.yaml');
  expoDb.execSync('PRAGMA query_only=ON');
  try {
    const snapshot = await scan();
    const { beats, files } = browse(snapshot);
    expect(JSON.stringify(snapshot)).not.toMatch(/private|beep/);
    expect(beats.find((row) => row.beat.id === 'a')?.beat.durationMs).toBe(1000);
    expect(beats.find((row) => row.beat.id === 'c')).toMatchObject({
      availability: 'local',
      beat: { durationMs: 5200, title: 'Arrival' },
    });
    const owners = (path: string) => files.find((f) => f.path === path)?.owners;
    expect(owners(fileA)?.sort()).toEqual(['Original · Beat 1', 'Other · Arrival']);
    expect(owners(fileB)).toEqual(['Original · Beat 2']);
    expect(owners(mic)).toEqual(['Original']);
    expect(owners('drafts/second/photo.jpg')).toEqual(['Other · Arrival']);
    expect(owners('drafts/second/working/pulse.yaml')).toEqual([]);
    expect(md5Calls).toEqual([]);
    writeCache(snapshot);
    expect(readCache()).toEqual(snapshot);
  } finally {
    expoDb.execSync('PRAGMA query_only=OFF');
  }
});

it('keeps missing beats, shared paths and same-named files distinct across offline rebuilds', async () => {
  const source: CatalogSource = async () =>
    ['a', 'b'].map((id) => ({
      id,
      revision: 'r1',
      location: `drafts/${id}/pulse.yaml`,
      title: id,
      beats: [
        {
          id: 'shared',
          title: 'Shared',
          durationMs: 1000,
          assets: [
            { id: 'same', path: fileA },
            { id: 'offline', path: null },
          ],
        },
      ],
    }));
  const first = await scan(source);
  writeCache(first);
  expect(readCache()).toEqual(first);
  const old = 'drafts/new/subfolder/a.mov';
  put(old);
  const added = await scan(source, first);
  const rows = browse(added);
  expect(rows.beats.map((row) => row.availability)).toEqual(['missing', 'missing']);
  expect(rows.files.find((file) => file.path === old)?.owners).toEqual([]);
  expect(rows.files.find((file) => file.path === fileA)?.owners).toHaveLength(2);
  const renamed = 'drafts/new/subfolder/renamed.mov';
  renameSync(join(env.docDir, old), join(env.docDir, renamed));
  rmSync(join(env.docDir, fileB));
  const changed = await scan(source, added);
  expect(changed.files.map((file) => file.path)).toContain(renamed);
  expect(changed.files.map((file) => file.path)).not.toContain(old);
  expect(changed.files.map((file) => file.path)).not.toContain(fileB);
  writeCache(changed);
  const [index] = readdirSync(env.cacheDir);
  rmSync(join(env.cacheDir, index));
  expect(readCache()?.projects).toEqual([]);
  expect(await scan(source)).toEqual(changed);
  expect(readFileSync(join(env.docDir, renamed), 'utf8')).toBe(old);
});

it('keeps last known metadata under an inaccessible folder until a successful scan', async () => {
  const before = await scan();
  const original = Directory.prototype.list;
  const list = jest.spyOn(Directory.prototype, 'list').mockImplementation(function (
    this: Directory,
  ) {
    if (this.path.endsWith('/segments')) throw new Error('Disconnected');
    return original.call(this);
  });
  const partial = await scan(currentProjects, before);
  expect(partial.unknown).toEqual(['drafts/test/segments']);
  expect(partial.files).toEqual(before.files);
  expect(browse(partial).beats.map((row) => row.availability)).toEqual(['unknown', 'unknown']);
  expect(browse(partial).files.find((file) => file.path === mic)?.unknown).toBe(false);
  writeCache(partial);
  expect(readCache()).toEqual(partial);
  list.mockRestore();
  expect(await scan(currentProjects, partial)).toEqual(before);
});

it('leaves the last complete scan intact after cancellation or a failed transaction', async () => {
  const before = await scan();
  writeCache(before);
  const controller = new AbortController();
  const original = Directory.prototype.list;
  jest.spyOn(Directory.prototype, 'list').mockImplementationOnce(function (this: Directory) {
    controller.abort();
    return original.call(this);
  });
  expect(await discover(currentProjects, before, controller.signal)).toBeNull();
  expect(() => writeCache({ ...before, files: [...before.files, before.files[0]] })).toThrow();
  expect(readCache()).toEqual(before);
});

it('discards malformed cached metadata and can rebuild from the original sources', async () => {
  const original = await scan();
  writeCache(original);
  const [name] = readdirSync(env.cacheDir);
  const index = new DatabaseSync(join(env.cacheDir, name));
  index.exec("UPDATE beats SET summary = json_remove(summary, '$.assets')");
  index.close();
  expect(readCache()).toBeNull();
  writeCache(await scan());
  expect(readCache()).toEqual(original);
});

it('opens a different disposable database in each library namespace', async () => {
  const before = await scan();
  writeCache(before);
  const first = env.cacheDir;
  env.cacheDir = join(env.docDir, 'other-cache');
  expect(readCache()?.projects).toEqual([]);
  writeCache({ projects: [], files: [], unknown: ['drafts'] });
  env.cacheDir = first;
  expect(readCache()).toEqual(before);
});
