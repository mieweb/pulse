import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { Directory, File } from 'expo-file-system';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import * as Y from 'yjs';

import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { PulseDocument } from './document';
import { beat } from './replica.fixture';
import { digest } from './replica';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/core/commit-pulse-revision', () => ({ commitPulseRevision: jest.fn() }));

// Model only the publication boundary. The native crash, locking and flush tests are
// in modules/pulse-revision/tests. The YAML and immutable updates here are real files.
const publish = jest.mocked(commitPulseRevision);
let root: string;
let folder: Directory;
let file: File;
let previous: File;
const create = () =>
  PulseDocument.create(folder, {
    id: 'interview',
    title: 'Interview',
    beats: [beat('A'), beat('B')],
  });
const reopen = () => PulseDocument.open(folder);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pulse-document-'));
  folder = new Directory(root, 'interview');
  file = new File(folder, 'pulse.yaml');
  previous = new File(folder, 'pulse.yaml.previous');
  publish.mockReset().mockImplementation((uri, expected, next, staged) => {
    const current = new File(uri, 'pulse.yaml');
    if ((current.exists ? current.textSync() : null) !== expected) throw new Error('stale');
    for (const path of staged) expect(new File(uri, path).exists).toBe(true);
    if (expected === next) return;
    if (expected !== null) new File(uri, 'pulse.yaml.previous').write(expected);
    current.write(next);
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('refuses a peer assigning ownership to a legacy private document', () => {
  const doc = create();
  const forged = new Y.Doc();
  forged.getMap('project').set('ownerId', 'a'.repeat(32));
  forged.getMap('project').set('ownerName', 'Attacker');
  expect(() => doc.commit(['receive', Y.encodeStateAsUpdate(forged)])).toThrow('identity');
  expect(reopen().revision.owner).toBeUndefined();
});

it('isolates revision readers and validation callbacks from the committed snapshot', () => {
  const doc = create();
  const view = doc.revision;
  view.history.length = 0;
  view.beats[0].title = 'Not an edit';
  expect(doc.revision).toEqual(reopen().revision);
  doc.commit(['rename', 'A', 'Saved'], [], (next) => {
    next.beats[0].title = 'Not the saved title';
    next.history.length = 0;
  });
  expect(doc.revision).toEqual(reopen().revision);
  expect(doc.revision.beats[0].title).toBe('Saved');
});

it('publishes only new files and reopens pending edits without SQLite', () => {
  const doc = create();
  const first = file.textSync();
  const media = new File(folder, 'source.mov');
  media.write('untouched');
  doc.commit(['rename', 'A', 'Arrival']);
  expect(previous.textSync()).toBe(first);
  const saved = reopen();
  expect(saved.revision.beats[0].title).toBe('Arrival');
  expect(saved.pending).toEqual(doc.pending);
  const [change] = doc.pending;
  expect(digest(change.bytes)).toBe(change.id);
  expect(publish).toHaveBeenLastCalledWith(folder.uri, first, file.textSync(), [
    'history/' + change.id,
  ]);
  expect(media.textSync()).toBe('untouched');
  change.bytes.fill(0);
  expect(digest(doc.pending[0].bytes)).toBe(change.id);
});

it('reopens an observed timeline and retries an uncertain editor commit only once', () => {
  const doc = create();
  const before = { ...doc.revision, submission: 'edit-1', writerId: 'phone' };
  const after = { ...before, beats: [{ ...before.beats[0], startMs: 500 }] };
  doc.commit(['rename', 'A', 'Opening']);
  const flush = publish.getMockImplementation()!;
  publish.mockImplementationOnce((...args) => {
    flush(...args);
    throw new Error('uncertain');
  });
  expect(() => doc.commit(['applyEditor', before, after])).toThrow('uncertain');
  const recovered = reopen();
  expect(recovered.atHistory(before.history).beats).toEqual(before.beats);
  const saved = recovered.revision;
  recovered.commit(['applyEditor', before, after]);
  expect(reopen().revision).toEqual(saved);
  expect(saved.pending).toHaveLength(2);
  expect(saved.beats).toMatchObject([{ id: 'A', title: 'Opening', startMs: 500 }]);
});

it('keeps a delayed dependency, pending deletion and exact delivery IDs across compaction', () => {
  const phone = create();
  // A second device starts from the identical committed revision in its own folder.
  const macFolder = new Directory(root, 'mac');
  macFolder.create();
  new File(macFolder, 'pulse.yaml').write(file.textSync());
  new Directory(macFolder, 'history').create();
  for (const key of phone.revision.history)
    new File(folder, 'history', key).copySync(new File(macFolder, 'history', key));
  const mac = PulseDocument.open(macFolder);
  // This device receives the second update first. The first one will not arrive until restart.
  mac.commit(['rename', 'A', 'Arrival']);
  mac.commit(['trim', 'A', 2000, 8000]);
  const [before, after] = mac.pending;
  phone.commit(['receive', after.bytes]);
  phone.commit(['remove', 'B']);
  phone.commit(['renameProject', 'My edit']);
  const [deletion, rename] = phone.pending;
  phone.commit(['acknowledge', [rename.id, after.id]]);
  phone.commit(['compact']);
  const restarted = reopen();
  expect(restarted.pending).toEqual([deletion]);
  expect(restarted.revision.beats[0].startMs).toBe(0);
  restarted.commit(['receive', before.bytes, before.bytes]);
  expect(reopen().revision.beats).toMatchObject([
    { id: 'A', title: 'Arrival', startMs: 2000, endMs: 8000 },
  ]);
  expect(reopen().pending).toEqual([deletion]);
});

it('never enrolls over a different seed, later local edits, or a recovery copy', () => {
  const doc = create();
  const initial = doc.update(doc.revision.history[0]);
  const enroll = (seed = initial) => PulseDocument.join(folder, seed, () => {});
  expect(() => enroll(new Uint8Array([1, 2]))).toThrow('already saved');
  doc.commit(['renameProject', 'Private edit']);
  const edited = file.textSync();
  expect(() => enroll()).toThrow('already saved');
  expect(file.textSync()).toBe(edited);
  file.write('damaged');
  expect(reopen().recovered).toBe(true);
  expect(() => enroll()).toThrow('already saved');
  expect(file.textSync()).toBe('damaged');
  expect(publish).toHaveBeenCalledTimes(2);
});

it('retries a failed first publication only with the validated seed and preserves staging', () => {
  const source = create();
  const [key] = source.revision.history;
  const seed = source.update(key);
  const target = new Directory(root, 'guest');
  const staged = new File(target, 'history', key);
  const interrupted = new File(target, 'history', 'incomplete.part');
  const current = new File(target, 'pulse.yaml');
  const validate = jest.fn<() => void>();
  const enroll = () => PulseDocument.join(target, seed, validate);
  publish.mockClear().mockImplementationOnce(() => {
    throw new Error('disk full');
  });
  expect(enroll).toThrow('disk full');
  expect(current.exists).toBe(false);
  expect(staged.bytesSync()).toEqual(seed);
  interrupted.write('keep');

  expect(() => PulseDocument.join(target, new Uint8Array([1]), validate)).toThrow('already saved');
  validate.mockImplementationOnce(() => {
    throw new Error('wrong owner');
  });
  expect(enroll).toThrow('wrong owner');
  staged.write('damaged');
  expect(enroll).toThrow('Damaged Pulse update');
  expect(staged.textSync()).toBe('damaged');
  expect(current.exists).toBe(false);
  expect(publish).toHaveBeenCalledTimes(1);

  staged.write(seed);
  expect(enroll().revision).toEqual(source.revision);
  expect(publish).toHaveBeenLastCalledWith(target.uri, null, current.textSync(), [
    'history/' + key,
  ]);
  expect(interrupted.textSync()).toBe('keep');
  expect(PulseDocument.open(target).revision).toEqual(source.revision);
});

it('never treats a missing primary with a recovery manifest or a corrupt primary as staging', () => {
  const source = create();
  const seed = source.update(source.revision.history[0]);
  const enroll = () => PulseDocument.join(folder, seed, () => {});
  const before = file.textSync();
  file.copySync(previous);
  file.delete();
  expect(enroll).toThrow('already saved');
  expect(file.exists).toBe(false);
  expect(previous.textSync()).toBe(before);
  previous.delete();
  file.write('damaged');
  expect(enroll).toThrow();
  expect(file.textSync()).toBe('damaged');
  expect(publish).toHaveBeenCalledTimes(1);
});

it('rejects a stale writer, including a no-op, without returning an unsaved update', () => {
  const winner = create();
  const stale = reopen();
  const idle = reopen();
  winner.commit(['renameProject', 'Winner']);
  expect(() => stale.commit(['renameProject', 'Stale'])).toThrow('stale');
  expect(() => idle.commit(['acknowledge', []])).toThrow('stale');
  expect(() => stale.pending).toThrow('Reopen');
  expect(reopen().revision.title).toBe('Winner');
  expect(reopen().pending).toEqual(winner.pending);
});

it.each([false, true])('reopens after a write error (manifest replaced = %s)', (replaced) => {
  const doc = create();
  const flush = publish.getMockImplementation()!;
  publish.mockImplementationOnce((...args) => {
    if (replaced) flush(...args);
    throw new Error(replaced ? 'uncertain' : 'full disk');
  });
  expect(() => doc.commit(['renameProject', 'Arrival'])).toThrow(
    replaced ? 'uncertain' : 'full disk',
  );
  expect(() => doc.pending).toThrow('Reopen');
  expect(() => doc.revision).toThrow('Reopen');
  const recovered = reopen();
  expect(recovered.revision.title).toBe(replaced ? 'Arrival' : 'Interview');
  expect(recovered.pending.length).toBe(replaced ? 1 : 0);
});

it('keeps the last verified revision read-only after damage, including during an open session', () => {
  const doc = create();
  doc.commit(['renameProject', 'First']);
  doc.commit(['renameProject', 'Second']);
  const before = previous.textSync();
  const damaged = new File(folder, 'history', doc.pending[1].id);
  damaged.write('corruption');
  expect(() => doc.commit(['renameProject', 'Third'])).toThrow('Damaged');
  const prior = reopen();
  expect(prior.recovered).toBe(true);
  expect(prior.revision.title).toBe('First');
  expect(prior.pending).toEqual([]);
  expect(() => prior.commit(['renameProject', 'Overwrite'])).toThrow('read-only');
  expect(previous.textSync()).toBe(before);
  expect(damaged.textSync()).toBe('corruption');
});

it('rejects unsafe paths, unsupported formats and untracked pending records before replay', () => {
  const doc = create();
  const revision = doc.revision;
  for (const change of [
    { history: ['../outside'], revision: digest('../outside') },
    { version: 3 },
    { pending: ['absent'] },
  ]) {
    file.write(stringify({ ...revision, ...change }));
    expect(reopen).toThrow(/Invalid Pulse document history|Unsupported Pulse document version/);
  }
});
