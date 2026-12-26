import { expect, it } from '@jest/globals';
import { stringify } from 'yaml';

import { liveAssets, referencedAssets } from './editor-metadata';
import { checkRecordSize } from './protocol';
import { digest, parseManifest, Replica, undoBaseline, type Manifest } from './replica';
import type { SharedActivity } from './shared-activity';

const asset = (id: string) => digest(id) + '.mp4';
const beat = (id: string) => ({ id, title: id, assetId: asset(id), sourceDurationMs: 5000 });
const initial = { id: 'pulse', title: 'Draft', beats: ['a', 'b', 'c'].map(beat) };
const archive = { document: digest('pre-share') + '.json', assets: [asset('b'), asset('old')] };
const manifest = (replica: Replica) => parseManifest(replica.save().yaml);
const events = (replica: Replica) => manifest(replica).activity!;
const order = (replica: Replica) => replica.beats.map((b) => b.id);
const share = () => Replica.create({ ...initial, shareHistory: true });

const addition = { kind: 'added', ids: ['a'], taken: null };
const checkpoint = JSON.stringify({ version: 1, past: [addition], future: [] });
const empty = JSON.stringify({ version: 1, past: [], future: [] });

it('keeps the original stacks and each writer’s latest checkpoint through a concurrent merge', () => {
  const owner = Replica.create({ ...initial, priorHistory: checkpoint, writerId: 'owner' });
  const guest = Replica.open(owner.save());
  const before = manifest(owner);
  expect(before.priorHistory).toEqual({ ...JSON.parse(checkpoint), assets: [] });
  expect(before.undoByWriter?.owner).toEqual(before.priorHistory);
  expect(before.undoAt?.owner).toEqual(undoBaseline(before));
  owner.acknowledge(before.pending);
  guest.acknowledge(before.pending);
  owner.applyEditor(
    { ...before, writerId: 'owner', submission: 'save' },
    { ...before, title: 'Edited', undoHistory: empty },
  );
  guest.saveHistory('guest', checkpoint);
  const edits = owner.pending;
  owner.receive(...guest.pending);
  guest.receive(...edits);
  const merged = manifest(Replica.open(guest.save()));
  expect(merged.priorHistory).toEqual(before.priorHistory);
  expect(merged.undoByWriter).toEqual({
    owner: { ...JSON.parse(empty), assets: [] },
    guest: before.priorHistory,
  });
  expect(merged.undoByWriter).toEqual(manifest(owner).undoByWriter);
  expect(merged.undoAt).toEqual({ owner: undoBaseline(merged), guest: undoBaseline(before) });
  const count = owner.pending.length;
  owner.saveHistory('owner', empty);
  expect(owner.pending).toHaveLength(count);
  owner.undo();
  expect(manifest(owner).title).toBe(initial.title);
  expect(manifest(owner).undoByWriter).toEqual(merged.undoByWriter);
});

it('resumes a large inline history out of order and reuses the unchanged prefix on append', () => {
  // Different contents in each block prevent compression/deduplication from hiding the limit.
  const text = Array.from({ length: 25 }, (_, n) => String.fromCharCode(65 + n).repeat(65536)).join(
    '',
  );
  const step = {
    kind: 'narrationCaption',
    takeId: 'take',
    before: null,
    after: JSON.stringify({ file: asset('take'), words: [{ text: text + '🎬', t0: 1, t1: 2 }] }),
  };
  const raw = JSON.stringify({ version: 1, past: [step], future: [] });
  const source = Replica.create({ ...initial, priorHistory: raw, writerId: 'me' });
  const [seed, ...rest] = source.save().files.values();
  expect(seed.length).toBeLessThan(10_000);
  expect(rest.length).toBeGreaterThan(2);
  for (const update of rest) checkRecordSize(update.length, true);
  const incoming = Replica.fromUpdate(seed);
  incoming.receive(...rest.slice(1).reverse());
  const partial = manifest(incoming);
  expect(partial.priorHistoryPending).toBe(true);
  expect(partial.priorHistory).toBeUndefined();
  expect(partial.undoByWriter).toBeUndefined();
  const resumed = Replica.open(incoming.save());
  resumed.receive(rest[0]);
  resumed.compact();
  const complete = resumed.save();
  expect(complete.files.size).toBeGreaterThan(1);
  const revision = parseManifest(complete.yaml);
  expect(revision.priorHistoryPending).toBeUndefined();
  expect(revision.priorHistory?.past).toEqual([step]);
  expect(revision.undoByWriter?.me).toEqual(revision.priorHistory);
  expect(revision.priorHistory?.assets).toEqual([asset('take')]);
  resumed.saveHistory('me', JSON.stringify({ version: 1, past: [step, addition], future: [] }));
  expect(resumed.pending).toHaveLength(1);
  expect(resumed.pending[0].length).toBeLessThan(80 * 1024);
});

it('publishes an existing owner’s inline history only once and rejects unsafe checkpoints', () => {
  const legacy = Replica.create(initial);
  expect(() => legacy.saveHistory('me', checkpoint)).toThrow('does not share');
  legacy.enableHistory(checkpoint, 'me');
  expect(manifest(legacy).undoByWriter?.me).toEqual(manifest(legacy).priorHistory);
  expect(() => legacy.enableHistory(empty)).toThrow('already');
  expect(() => legacy.saveHistory('__proto__', empty)).toThrow('writer');
  expect(() =>
    legacy.saveHistory('me', JSON.stringify({ ...JSON.parse(empty), callback: 'secret' })),
  ).toThrow();
  const saved = legacy.save();
  const m = parseManifest(saved.yaml);
  m.priorHistory!.assets.push(asset('other'));
  expect(() => parseManifest(stringify(m))).toThrow('recordings');
  m.priorHistory!.assets.pop();
  m.undoAt!.me = digest('unrelated cut');
  expect(() => Replica.open({ ...saved, yaml: stringify(m) })).toThrow('disagree');
});

it('recovers only explicit legacy deletions in their latest positions after compaction', () => {
  const source = Replica.create({ ...initial, beats: [...'abcdef'].map(beat) });
  source.placeAfter('b', 'd');
  source.remove('a');
  source.remove('d');
  source.remove('f');
  const before = manifest(source);
  source.applyEditor(before, { ...before, beats: before.beats.filter((b) => b.id !== 'b') });
  source.rename('b', 'Updated while hidden');
  source.trim('b', 200, 4700);
  source.insertAfter({ ...beat('damaged'), assetId: '../movie.mp4' }, 'd');
  source.remove('damaged');
  source.remove('e');
  source.undo();
  source.insertAfter(beat('undone'), 'c');
  source.undo();
  expect(order(source)).toEqual(['c', 'e']);
  const saved = source.save();
  const removals = source.earlierDeletions();
  expect(removals.map(({ deleted, previous, next }) => [deleted.id, previous, next])).toEqual([
    ['a', undefined, 'c'],
    ['d', 'c', 'e'],
    ['b', 'c', 'e'],
    ['f', 'e', undefined],
  ]);
  expect(removals[2].deleted).toEqual({
    ...beat('b'),
    title: 'Updated while hidden',
    startMs: 200,
    endMs: 4700,
    caption: '',
  });
  expect(new Set(removals.map((r) => r.receiptId)).size).toBe(removals.length);
  expect(source.canRedo).toBe(true);
  expect(source.save()).toEqual(saved);
  source.acknowledge(manifest(source).pending);
  source.compact();
  const reopened = Replica.open(source.save());
  expect(reopened.earlierDeletions()).toEqual(removals);
  reopened.remove('c');
  reopened.remove('e');
  expect(reopened.earlierDeletions().every((r) => !r.previous && !r.next)).toBe(true);
});

it('keeps legacy shares private and includes only consented archive assets in new shares', () => {
  const legacy = Replica.create(initial);
  legacy.remove('b');
  expect(manifest(Replica.open(legacy.save())).activity).toBeUndefined();
  expect(referencedAssets(manifest(legacy))).toEqual([asset('a'), asset('c')]);
  expect(() => legacy.restoreBeat(beat('b'))).toThrow('does not share');
  const shared = Replica.create({ ...initial, archive });
  const seed = manifest(shared);
  const guest = Replica.fromUpdate(shared.update(seed.history[0]));
  expect(manifest(guest)).toMatchObject({ archive, activity: [] });
  const original = { ...beat('old'), startMs: 100, endMs: 700, caption: 'Deleted before sharing' };
  guest.restoreBeat(original, 'missing', 'c');
  expect(order(guest)).toEqual(['a', 'b', 'old', 'c']);
  expect(guest.beat('old')).toMatchObject(original);
  expect(() => guest.restoreBeat(original)).toThrow('already on the timeline');
  guest.remove('b');
  const saved = manifest(Replica.open(guest.save()));
  expect(liveAssets(saved)).toEqual([asset('a'), asset('old'), asset('c')]);
  expect(referencedAssets(saved).sort()).toEqual(
    [...liveAssets(saved), archive.document, asset('b')].sort(),
  );
  expect(saved.activity?.map((a) => a.kind)).toEqual(['restore', 'delete']);
});

it('keeps every direct command through undo, redo, compaction, and repeated out-of-order delivery', () => {
  const source = share();
  const peer = Replica.open(source.save());
  source.renameProject('Revised');
  source.insertAfter(beat('d'), 'b');
  source.rename('d', 'Guest');
  source.placeAfter('d', 'a');
  source.setCaption('d', 'Keep me');
  source.trim('d', 500, 3500);
  source.remove('d');
  const deletion = events(source).at(-1)!;
  expect(deletion).toMatchObject({
    kind: 'delete',
    previous: 'a',
    next: 'b',
    deleted: { ...beat('d'), title: 'Guest', startMs: 500, endMs: 3500, caption: 'Keep me' },
  });
  source.undo();
  expect(order(source)).toEqual(['a', 'd', 'b', 'c']);
  expect(source.canRedo).toBe(true);
  source.redo();
  expect(order(source)).toEqual(['a', 'b', 'c']);
  const recorded = events(source);
  expect(recorded.map((a) => a.kind)).toEqual([
    'project',
    'add',
    'rename',
    'move',
    'caption',
    'trim',
    'delete',
    'undo',
    'restore',
    'redo',
    'delete',
  ]);
  expect(recorded[6]).toEqual(deletion);
  expect(new Set(recorded.map((e) => e.id)).size).toBe(recorded.length);
  peer.receive(...source.pending.reverse(), ...source.pending);
  expect(peer.canUndo).toBe(false);
  peer.compact();
  const reopened = Replica.open(peer.save());
  expect(events(reopened)).toEqual(recorded);
  expect(referencedAssets(manifest(reopened))).toContain(asset('d'));
  reopened.restoreBeat(deletion.deleted!, deletion.previous, deletion.next);
  expect(order(reopened)).toEqual(['a', 'd', 'b', 'c']);
  expect(reopened.beat('d')).toMatchObject(deletion.deleted!);
});

it('preserves hidden edits, and a concurrent deletion wins over an explicit Restore', () => {
  const one = share();
  const two = Replica.open(one.save());
  const peer = Replica.open(one.save());
  one.remove('b');
  two.rename('b', 'Peer title');
  one.receive(...two.pending);
  const deleted = events(one).find((e) => e.kind === 'delete')!;
  const preview = one.planRestore(deleted.deleted!, deleted.previous, deleted.next);
  expect(preview.beat.title).toBe('Peer title');
  expect(preview.beats.map((b) => b.id)).toEqual(['a', 'b', 'c']);
  expect(order(one)).toEqual(['a', 'c']);
  one.restoreBeat(deleted.deleted!, deleted.previous, deleted.next);
  expect(one.beat('b').title).toBe('Peer title');
  peer.remove('b');
  one.receive(...peer.pending);
  peer.receive(...one.pending, ...two.pending);
  expect(order(one)).toEqual(['a', 'c']);
  expect(events(peer)).toEqual(events(one));
  const reopened = Replica.open(peer.save());
  reopened.restoreBeat(deleted.deleted!, deleted.previous, deleted.next);
  expect(order(reopened)).toEqual(['a', 'b', 'c']);
  expect(reopened.beat('b').title).toBe('Peer title');
});

it('journals editor mutations once and retains an add and delete that never reached a live revision', () => {
  const source = share();
  const before = manifest(source);
  const [a, b, c] = before.beats;
  const after = {
    ...before,
    beats: [c, { ...a, caption: 'New caption', startMs: 200 }],
    removals: [
      { receiptId: 'first', deleted: b, previous: 'a', next: 'c' },
      { receiptId: 'offline', deleted: beat('d'), previous: 'a' },
    ],
  };
  source.applyEditor({ ...before, submission: 'one' }, after);
  source.applyEditor({ ...before, submission: 'one' }, after);
  const current = manifest(source);
  source.applyEditor(current, { ...current, removals: after.removals });
  const saved = Replica.open(source.save());
  const activity = events(saved);
  expect(activity.filter((e) => e.kind === 'delete').map((e) => e.id)).toEqual([
    'first',
    'offline',
  ]);
  expect(activity.map((e) => e.kind)).toEqual([
    'delete',
    'add',
    'delete',
    'move',
    'caption',
    'trim',
  ]);
  expect(liveAssets(manifest(saved))).toEqual([asset('c'), asset('a')]);
  expect(referencedAssets(manifest(saved)).sort()).toEqual(['a', 'b', 'c', 'd'].map(asset).sort());
  const offline = activity.find((e) => e.id === 'offline')!;
  saved.restoreBeat(offline.deleted!, offline.previous, offline.next);
  expect(order(saved)).toEqual(['c', 'a', 'd']);
});

it('keeps deletion and restoration events even when the live rows end up unchanged', () => {
  const source = share();
  const before = manifest(source);
  const deleted = before.beats[1];
  const removals = [
    { receiptId: 'delete-1', deleted, previous: 'a', next: 'c' },
    { receiptId: 'delete-2', deleted, previous: 'a', next: 'c' },
  ];
  source.applyEditor(before, { ...before, removals });
  const revised = manifest(source);
  expect(revised.beats).toEqual(before.beats);
  expect(revised.activity?.map((e) => e.kind)).toEqual(['delete', 'restore', 'delete', 'restore']);
  source.applyEditor(revised, { ...revised, removals });
  expect(events(source)).toEqual(revised.activity);
});

it('restores unsynced edits from the final deletion alongside intervening peer changes', () => {
  const source = share();
  const before = manifest(source);
  const [a, b, c] = before.beats;
  const peer = Replica.open(source.save());
  peer.setCaption('b', 'Peer caption');
  peer.rename('a', 'Peer title');
  source.receive(...peer.pending);
  const final = { ...b, title: 'Final title', startMs: 550, endMs: 3750 };
  source.applyEditor(before, {
    ...before,
    beats: [a, c],
    removals: [
      { receiptId: 'first', deleted: { ...b, title: 'First title' } },
      { receiptId: 'restored', deleted: { ...a, title: 'Temporary title' } },
      { receiptId: 'last', deleted: final, previous: 'a', next: 'c' },
    ],
  });
  peer.receive(...source.pending);
  const reopened = Replica.open(peer.save());
  expect(order(reopened)).toEqual(['a', 'c']);
  expect(reopened.beat('a').title).toBe('Peer title');
  const receipt = events(reopened).find((e) => e.id === 'last')!;
  expect(receipt.deleted).toMatchObject({ title: 'Final title', startMs: 550, endMs: 3750 });
  reopened.restoreBeat(receipt.deleted!, receipt.previous, receipt.next);
  expect(order(reopened)).toEqual(['a', 'b', 'c']);
  expect(reopened.beat('b')).toMatchObject({
    title: 'Final title',
    startMs: 550,
    endMs: 3750,
    caption: 'Peer caption',
  });
});

it('refuses duplicate or malformed activity, unverified recordings and private fields', () => {
  const source = share();
  source.remove('b');
  const m = manifest(source);
  const [deletion] = m.activity!;
  const altered = (entry: Partial<SharedActivity>) => [{ ...deletion, ...entry }];
  const corrupted: Partial<Manifest>[] = [
    { archive: { ...archive, document: '../private.json' } },
    { archive: { ...archive, assets: ['unverified'] } },
    { activity: [deletion, deletion] },
    { activity: altered({ beatId: 'wrong' }) },
    { activity: altered({ previous: '../draft' }) },
    { activity: altered({ previous: 'b' }) },
    { activity: altered({ next: 'a' }) },
    { activity: altered({ deleted: { ...deletion.deleted!, assetId: '../a' } }) },
    { activity: altered({ deleted: { ...deletion.deleted!, endMs: 9000 } }) },
    {
      activity: altered({ deleted: { ...deletion.deleted!, editor: '{"undoHistory":"private"}' } }),
    },
  ];
  for (const patch of corrupted)
    expect(() =>
      parseManifest(stringify({ ...m, ...patch }, { aliasDuplicateObjects: false })),
    ).toThrow();
  expect(() => source.restoreBeat({ ...beat('x'), assetId: 'unverified' })).toThrow();
  expect(() => source.restoreBeat(beat('b'), 'a', 'a')).toThrow();
  expect(events(source)).toEqual([deletion]);
});
