import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import '@/test-support/project-cut-fixture';
import { Directory, env } from '@/test-support/expo-fs-node';
import { db } from '@/db/client';
import { saveEditorLink } from '@/db/editor-link';
import { drafts, EDITOR_LINK_PREFIX, localSettings, segments } from '@/db/schema';
import { readCache, writeCache } from '@/features/library-catalog/cache';
import { browse } from '@/features/library-catalog/catalog';
import { discover } from '@/features/library-catalog/discovery';
import { withDocuments } from '@/features/library-catalog/documents';
import { readDocument, librarySource } from './catalog-source';
import { PulseDocument } from './document';
import { Replica, seedReplica } from './replica.fixture';

jest.mock('@/core/commit-pulse-revision', () => ({ commitPulseRevision: jest.fn() }));

// Only this fixture uses a fixed asset layout. A basename alone never identifies a recording.
const sourcePath = (assetId: string) => `drafts/media/${assetId}/source.mov`;
const shared = sourcePath('asset-A');
const first = 'drafts/p1/pulse.yaml';
const second = 'drafts/p2/pulse.yaml';
const link = {
  draftId: 'view',
  writerId: 'owner',
  history: [],
  stamp: 'cut',
  files: [],
  clips: [],
  takes: [],
};

function drop(path: string, content: string | Uint8Array) {
  mkdirSync(dirname(join(env.docDir, path)), { recursive: true });
  writeFileSync(join(env.docDir, path), content);
}

function saveProject(path: string, replica: Replica) {
  const { yaml, files } = replica.save();
  for (const [key, bytes] of files) drop(join(dirname(path), 'history', key), bytes);
  drop(path, yaml);
}

function reopen(path: string) {
  const history = join(env.docDir, dirname(path), 'history');
  return Replica.open({
    yaml: readFileSync(join(env.docDir, path), 'utf8'),
    files: new Map(readdirSync(history).map((key) => [key, readFileSync(join(history, key))])),
  });
}

describe('Pulse documents in the production library catalog', () => {
  let interview: Replica;
  let source: ReturnType<typeof withDocuments>;
  const verify = jest.spyOn(PulseDocument, 'open');

  async function rebuild() {
    const result = await discover(source, readCache(), new AbortController().signal);
    if (!result) throw new Error('Unexpected cancellation');
    writeCache(result);
    return browse(readCache()!);
  }

  function loseCatalog() {
    rmSync(env.cacheDir, { recursive: true });
    source = withDocuments(readDocument, sourcePath);
  }

  beforeEach(async () => {
    // Reuse the migrated test library and its temporary sandbox. One stale legacy row, one
    // document with no row. Neither the previous file index nor pulse.db owns either cut.
    db.delete(drafts).run();
    db.delete(localSettings).run();
    db.insert(drafts).values({ id: 'p1', name: 'Stale title' }).run();
    env.docDir = join(env.docDir, 'Documents');
    env.cacheDir = join(env.docDir, 'Cache');
    interview = seedReplica('p1', 'Interview', ['A', 'B']);
    saveProject(first, interview);
    saveProject(second, seedReplica('p2', 'Highlights', ['A']));
    drop(shared, 'one synthetic recording');
    source = withDocuments(readDocument, sourcePath);
    verify.mockClear();
    await rebuild();
  });

  it('rebuilds shared, missing and unreferenced files without revalidating unchanged history', async () => {
    const loose = 'drafts/incoming/day-2/source.mov';
    drop(loose, 'same name, different recording');
    const before = await rebuild();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(before.beats.map((b) => [b.projectTitle, b.beat.id, b.availability])).toEqual([
      ['Interview', 'A', 'local'],
      ['Interview', 'B', 'missing'],
      ['Highlights', 'A', 'local'],
    ]);
    expect(before.files).toHaveLength(6); // Includes both history files.
    expect(before.files.slice(0, 2).map((row) => row.path)).toEqual([loose, shared]);
    expect(before.files.find((row) => row.path === first)?.owners).toEqual(['Interview']);
    expect(before.files.find((row) => row.path.startsWith('drafts/p2/history/'))?.owners).toEqual([
      'Highlights',
    ]);
    expect(before.files.find((f) => f.path === shared)?.owners).toHaveLength(2);
    expect(before.files.find((f) => f.path === loose)?.owners).toEqual([]);
    loseCatalog();
    expect(await rebuild()).toEqual(before);
  });

  it('lists a document directly from disk with no matching row or guessed file', async () => {
    drop('drafts/p2/media/asset-A', 'local original');
    const catalog = await discover(librarySource, null, new AbortController().signal);
    expect(browse(catalog!).beats).toMatchObject([
      { document: true, availability: 'missing' },
      { document: true, availability: 'missing' },
      { document: true, projectTitle: 'Highlights', availability: 'local' },
    ]);
  });

  it('opens verified personal beats through the local draft and clip IDs, never through the cache', async () => {
    db.insert(drafts).values({ id: 'view', name: 'Local editor copy' }).run();
    db.insert(segments)
      .values({
        id: 'local-A',
        draftId: 'view',
        order: 0,
        originalFilename: 'drafts/view/segments/a.mov',
        durationMs: 10000,
      })
      .run();
    const revision = PulseDocument.open(
      new Directory(env.docDir, 'drafts', 'p2') as never,
    ).revision;
    const personal = {
      ...link,
      personal: true,
      writerId: 'p2',
      history: revision.history,
      clips: [['A', 'local-A'] as [string, string]],
    };
    saveEditorLink('p2', personal);
    const listed = await discover(librarySource, null, new AbortController().signal);
    expect(listed!.projects.map((p) => p.id)).toEqual(['p1', 'p2']);
    const row = browse(listed!).beats.find((item) => item.projectId === 'p2')!;
    expect(row.document).toBe(true);
    expect(row.localBeat?.()).toEqual({ draftId: 'view', clipId: 'local-A' });
    expect(
      browse(listed!).beats.find((item) => item.projectId === 'p1')?.localBeat,
    ).toBeUndefined();

    writeCache(listed!);
    const cache = readCache()!;
    expect(browse(cache).beats.some((item) => item.localBeat)).toBe(false);
    const current = await discover(librarySource, cache, new AbortController().signal);
    expect(
      browse(current!)
        .beats.find((item) => item.projectId === 'p2')
        ?.localBeat?.(),
    ).toEqual({
      draftId: 'view',
      clipId: 'local-A',
    });
    expect(browse({ ...listed!, unknown: [second] }).beats.some((item) => item.localBeat)).toBe(
      false,
    );

    for (const changed of [
      { left: true },
      { personal: false },
      { history: [] },
      { writerId: 'other' },
      { clips: [] },
    ]) {
      saveEditorLink('p2', { ...personal, ...changed });
      expect(row.localBeat?.()).toBeUndefined();
      expect(browse(listed!).beats.some((item) => item.localBeat)).toBe(false);
    }
    db.delete(localSettings).run();
    expect(row.localBeat?.()).toBeUndefined();
  });

  it('shows a shared Pulse once and falls back to the editor draft if the document is missing', async () => {
    db.insert(drafts).values({ id: 'view', name: 'Local editor copy' }).run();
    saveEditorLink('p2', link);
    const listed = async () => {
      const catalog = await discover(librarySource, null, new AbortController().signal);
      return catalog!.projects.map((p) => p.title).sort();
    };
    expect(await listed()).toEqual(['Highlights', 'Interview']);
    saveEditorLink('p2', { ...link, left: true });
    expect(await listed()).toEqual(['Highlights', 'Interview', 'Local editor copy']);
    saveEditorLink('p2', link);
    rmSync(join(env.docDir, second));
    expect(await listed()).toEqual(['Interview', 'Local editor copy']);
  });

  it.each(['{', JSON.stringify({ draftId: 'view' })])(
    'keeps both listings and continues discovery when an editor checkpoint is damaged (%s)',
    async (value) => {
      db.insert(drafts)
        .values([
          { id: 'view', name: 'Local editor copy' },
          { id: 'other', name: 'Healthy editor copy' },
        ])
        .run();
      db.insert(localSettings)
        .values({ key: EDITOR_LINK_PREFIX + 'p1', value })
        .run();
      saveEditorLink('p2', { ...link, draftId: 'other' });
      const loose = 'drafts/incoming/day-2/new.mov';
      drop(loose, 'new recording');
      const scanned = await discover(librarySource, null, new AbortController().signal);
      expect(scanned!.projects.map((p) => p.title).sort()).toEqual([
        'Highlights',
        'Interview',
        'Local editor copy',
      ]);
      expect(browse(scanned!).files.find((f) => f.path === loose)).toMatchObject({
        unknown: false,
        owners: [],
      });
      expect(scanned!.unknown).toEqual([]);
    },
  );

  it('does not let a hand edit reuse the verification of the same history', async () => {
    const yaml = readFileSync(join(env.docDir, first), 'utf8');
    drop(first, yaml.replace('title: Interview', 'title: Edited'));
    const partial = await rebuild();
    expect(partial.beats.map((b) => b.availability)).toEqual(['unknown', 'unknown', 'local']);
    expect(partial.files.filter((f) => f.path === first)).toMatchObject([
      { unknown: true, owners: ['Interview'] },
    ]);
    expect(readCache()?.projects[0].title).toBe('Interview');
  });

  it('updates healthy documents and files through damaged history, restart and repair', async () => {
    const history = 'drafts/p1/history/' + interview.save().files.keys().next().value;
    const loose = 'drafts/incoming/new.mov';
    drop(history, 'damaged');
    drop(loose, 'incoming');
    saveProject(second, seedReplica('p2', 'Renamed', ['A', 'C']));
    const partial = await rebuild();
    expect(partial.beats.map((b) => [b.projectTitle, b.beat.id, b.availability])).toEqual([
      ['Interview', 'A', 'unknown'],
      ['Interview', 'B', 'unknown'],
      ['Renamed', 'A', 'local'],
      ['Renamed', 'C', 'missing'],
    ]);
    expect(partial.files.find((file) => file.path === loose)?.unknown).toBe(false);
    expect(readCache()?.unknown).toEqual([first]);
    source = withDocuments(readDocument, sourcePath);
    expect(await rebuild()).toEqual(partial);
    expect(readFileSync(join(env.docDir, history), 'utf8')).toBe('damaged');
    saveProject(first, interview);
    expect((await rebuild()).beats[0].availability).toBe('local');
    expect(readCache()?.unknown).toEqual([]);
  });

  it('marks a verified recovery cut unavailable without replacing a newer cached summary', async () => {
    drop(first + '.previous', readFileSync(join(env.docDir, first)));
    interview.rename('A', 'Recent');
    saveProject(first, interview);
    const open = jest.spyOn(PulseDocument, 'open').mockClear();
    expect((await rebuild()).beats[0].beat.title).toBe('Recent');
    expect(open).toHaveBeenCalledTimes(1);
    const history = 'drafts/p1/history/' + [...interview.save().files.keys()].at(-1);
    drop(history, 'damaged');
    expect((await rebuild()).beats[0]).toMatchObject({
      availability: 'unknown',
      beat: { title: 'Recent' },
    });
    loseCatalog();
    const cold = await rebuild();
    expect(cold.beats[0]).toMatchObject({ availability: 'unknown', beat: { title: 'A' } });
    expect(cold.beats.at(-1)).toMatchObject({ projectTitle: 'Highlights', availability: 'local' });
    expect(readCache()?.unknown).toEqual([first]);
    saveProject(first, interview);
    expect((await rebuild()).beats[0]).toMatchObject({
      availability: 'local',
      beat: { title: 'Recent' },
    });
  });

  it.each([null, '', 'broken: pulse-document\ninvalid: ['])(
    'recovers a verified previous cut on a cold scan with a missing or damaged manifest (%s)',
    async (damaged) => {
      const original = readFileSync(join(env.docDir, second));
      drop(second + '.previous', original);
      if (damaged === null) rmSync(join(env.docDir, second));
      else drop(second, damaged);
      loseCatalog();
      const scanned = await discover(librarySource, null, new AbortController().signal);
      expect(scanned!.unknown).toEqual([second]);
      expect(browse(scanned!).beats).toContainEqual(
        expect.objectContaining({
          projectTitle: 'Highlights',
          document: true,
          availability: 'unknown',
        }),
      );
      if (damaged === null) expect(existsSync(join(env.docDir, second))).toBe(false);
      else expect(readFileSync(join(env.docDir, second), 'utf8')).toBe(damaged);
      expect(readFileSync(join(env.docDir, second + '.previous'))).toEqual(original);
    },
  );

  it('checks a previous-only manifest against its history before listing any beats', async () => {
    renameSync(join(env.docDir, second), join(env.docDir, second + '.previous'));
    rmSync(join(env.docDir, dirname(second), 'history'), { recursive: true });
    loseCatalog();
    const scanned = await discover(librarySource, null, new AbortController().signal);
    expect(scanned!.unknown).toEqual([second]);
    expect(scanned!.projects.map((project) => project.title)).toEqual(['Interview']);
  });

  it('keeps the library browsable on a cold scan without a recoverable cut', async () => {
    // The same source instance may have scanned another library with this ID.
    await discover(librarySource, null, new AbortController().signal);
    env.docDir = join(env.docDir, 'other-library');
    saveProject(first, interview);
    drop(second, 'format: pulse-document\ninvalid: [');
    drop(shared, 'different recording');
    const scanned = await discover(librarySource, null, new AbortController().signal);
    expect(scanned?.unknown).toEqual([second]);
    expect(scanned?.projects.map((p) => p.title)).toEqual(['Interview']);
    expect(scanned?.files.map((f) => f.path)).toContain(shared);
    expect(browse(scanned!).files.find((f) => f.path === second)?.unknown).toBe(true);
  });

  it('refreshes paths without editing either Pulse or guessing a replacement', async () => {
    const originals = () => [first, second].map((p) => readFileSync(join(env.docDir, p)));
    const initial = originals();
    const moved = 'drafts/incoming/source.mov';
    const removed = 'drafts/unrelated/source.mov';
    mkdirSync(dirname(join(env.docDir, moved)));
    drop(removed, 'temporary');
    await rebuild();
    rmSync(join(env.docDir, removed));
    renameSync(join(env.docDir, shared), join(env.docDir, moved));
    const refreshed = await rebuild();
    expect(refreshed.beats).toHaveLength(3);
    expect(refreshed.beats.every((b) => b.availability === 'missing')).toBe(true);
    expect(refreshed.files.filter((f) => f.path.endsWith('.mov'))).toMatchObject([
      { path: moved, owners: [] },
    ]);
    expect(originals()).toEqual(initial);
    loseCatalog();
    expect(await rebuild()).toEqual(refreshed);
  });

  it('reopens an offline edit after a save before the catalog refresh', async () => {
    interview.rename('A', 'Arrival');
    saveProject(first, interview);
    expect(readCache()?.projects[0].beats[0].title).toBe('A');
    loseCatalog();
    const reopened = reopen(first);
    expect(reopened.beat('A').title).toBe('Arrival');
    expect(reopened.pending).toEqual(interview.pending);
    expect((await rebuild()).beats[0].beat.title).toBe('Arrival');
  });

  it('keeps document summaries when a folder disconnects, without reviving stale rows', async () => {
    const original = Directory.prototype.list;
    const list = jest.spyOn(Directory.prototype, 'list').mockImplementation(function (
      this: Directory,
    ) {
      if (this.name === 'p1' || this.name === 'p2') throw new Error('Disconnected');
      return original.call(this);
    });
    const partial = await rebuild();
    expect(partial.beats.map((row) => row.projectTitle)).toEqual([
      'Interview',
      'Interview',
      'Highlights',
    ]);
    expect(partial.beats.every((row) => row.availability === 'unknown')).toBe(true);
    expect(readCache()?.unknown).toEqual(['drafts/p1', 'drafts/p2']);
    list.mockRestore();
    expect((await rebuild()).beats[0].availability).toBe('local');
  });

  it('ignores loose or supplemental YAML and keeps the last listing on verification failure', async () => {
    drop('drafts/copying/subfolder/pulse.yaml', 'beats: [');
    drop('drafts/legacy/pulse.yaml', 'beats: []\nhistory: []');
    drop('drafts/legacy/pulse.yaml.previous', 'beats: []');
    drop('drafts/incoming/pulse.yaml.previous', 'beats: []');
    const before = await rebuild();
    expect(before.beats).toHaveLength(3);
    expect(readCache()?.unknown).toEqual([]);
    saveProject(first, seedReplica('wrong-id', 'Another project', ['A']));
    const partial = await rebuild();
    expect(partial.beats[0]).toMatchObject({ projectTitle: 'Interview', availability: 'unknown' });
    expect(readCache()?.unknown).toEqual([first]);
    drop(first, 'beats: [');
    expect((await rebuild()).beats).toEqual(partial.beats);
    expect(readCache()?.unknown).toEqual([first]);
  });
});
