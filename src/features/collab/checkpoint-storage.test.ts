import { expect, it } from '@jest/globals';
import { encodeUtf8 } from 'lib0/string';
import * as Y from 'yjs';

import { digest, parseManifest, Replica, undoBaseline, type InlineHistory } from './replica';

const project = { id: 'test', title: 'Test', beats: [], shareHistory: true };
const order = Array.from({ length: 10 }, (_, i) => digest('beat-' + i).slice(0, 36));
const defaults = Object.fromEntries(order.map((id) => [id, null]));
const snapshot = (n: number) => ({
  order,
  edits: defaults,
  captions: defaults,
  captionY: n / 1000,
});
const action = (n: number) => ({ kind: 'state', snapshot: snapshot(n) });
const revision = (replica: Replica) => parseManifest(replica.toYAML());

it('keeps short additions grouped even when the oldest addition falls off the stack', () => {
  const source = Replica.create(project);
  const steps = Array.from({ length: 140 }, (_, index) => ({
    kind: 'added',
    ids: [digest(String(index)).slice(0, 36)],
    taken: null,
  }));
  for (let end = 100; end <= steps.length; end++) {
    const past = steps.slice(end - 100, end);
    source.saveHistory('owner', JSON.stringify({ version: 1, past, future: [] }));
  }
  expect(source.pending.reduce((sum, value) => sum + value.length, 0)).toBeLessThan(175_000);
  expect(revision(source).undoByWriter?.owner.past).toEqual(steps.slice(-100));
});

it('retains every available step while a hundred-step window advances without resending the stack', () => {
  const source = Replica.create(project);
  const [seed] = source.save().files.values();
  let past = Array.from({ length: 100 }, (_, i) => action(i));
  const checkpoint = (n: number) =>
    JSON.stringify({ version: 1, past, future: [], current: snapshot(n) });
  source.saveHistory('owner', checkpoint(100));
  const start = source.pending.length;
  expect(start).toBe(1);
  for (let n = 101; n <= 140; n++) {
    past = [...past.slice(1), action(n - 1)];
    source.saveHistory('owner', checkpoint(n));
  }
  const updates = source.pending;
  // Each rollover adds the changed snapshots and bounded index. Repeatedly
  // re-encoding the retained 99 steps used to cost over 5 MB here.
  expect(updates.slice(start).reduce((sum, value) => sum + value.length, 0)).toBeLessThan(600_000);
  const receiver = Replica.fromUpdate(seed);
  receiver.receive(...updates.slice(1).reverse());
  expect(revision(receiver).undoByWriter).toBeUndefined();
  const resumed = Replica.open(receiver.save());
  resumed.receive(updates[0]);
  expect(revision(resumed).undoByWriter?.owner).toEqual({
    ...JSON.parse(checkpoint(140)),
    assets: [],
  });
  const before = resumed.pending.length;
  resumed.saveHistory('owner', checkpoint(140));
  expect(resumed.pending).toHaveLength(before);
});

it('shares a large step once when the imported history and current cursor overlap at different positions', () => {
  const file = digest('voice') + '.caf';
  const text = '🎬'.repeat(40_000);
  const caption = {
    kind: 'narrationCaption' as const,
    takeId: 'voice',
    before: null,
    after: JSON.stringify({ file, words: [{ text, t0: 1, t1: 2 }] }),
  };
  const priorHistory: InlineHistory = {
    version: 1,
    past: [{ kind: 'added', ids: ['first'], taken: null }, caption],
    future: [],
    assets: [file],
  };
  const current = { ...priorHistory, past: [caption] };
  const original = revision(Replica.create(project));
  const undoAt = { [original.id]: undoBaseline(original) };
  const undoByWriter = { [original.id]: current };
  const source = Replica.collaborate(
    { ...original, version: 2, priorHistory, undoByWriter, undoAt },
    { id: 'b'.repeat(32), name: 'Owner' },
  );
  const [seed, ...updates] = source.save().files.values();
  expect(updates.reduce((sum, value) => sum + value.length, 0)).toBeLessThan(180_000);
  const guest = Replica.fromUpdate(seed);
  guest.receive(...updates.reverse());
  expect(revision(Replica.open(guest.save()))).toMatchObject({
    priorHistory,
    undoByWriter,
    undoAt,
  });
});

it('reopens fixed-size v1 blocks and retains their original history after a new save', () => {
  const legacy = new Y.Doc();
  const source = Replica.create(project);
  const [seed] = source.save().files.values();
  Y.applyUpdate(legacy, seed);
  const past = Array.from({ length: 60 }, (_, i) => action(i));
  const old = { version: 1, past, future: [] };
  const bytes = encodeUtf8(JSON.stringify(old));
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 65536) {
    const chunk = bytes.slice(i, i + 65536);
    parts.push(digest(chunk));
    legacy.getMap('history-parts').set(digest(chunk), chunk);
  }
  expect(parts.length).toBeGreaterThan(1);
  legacy.getMap('project').set('sharedHistory', JSON.stringify(parts));
  legacy
    .getArray('undo-checkpoints')
    .push([{ writerId: 'owner', parts, at: undoBaseline(revision(source)) }]);
  const upgraded = Replica.fromUpdate(Y.encodeStateAsUpdate(legacy));
  expect(revision(upgraded).undoByWriter?.owner).toEqual({ ...old, assets: [] });
  const next = { version: 1, past: past.slice(0, -1), future: past.slice(-1) };
  upgraded.saveHistory('owner', JSON.stringify(next));
  const current = revision(Replica.open(upgraded.save()));
  expect(current.priorHistory).toEqual({ ...old, assets: [] });
  expect(current.undoByWriter?.owner).toEqual({ ...next, assets: [] });
});
