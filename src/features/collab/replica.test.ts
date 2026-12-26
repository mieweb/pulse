import { expect, it } from '@jest/globals';
import { stringify } from 'yaml';
import { digest, parseManifest } from './replica';
import { beat, Replica, seedReplica } from './replica.fixture';

function devices() {
  const seed = seedReplica().save();
  return [Replica.open(seed), Replica.open(seed), Replica.open(seed)];
}

function exchange(replicas: Replica[]) {
  const changes = replicas.map((replica) => replica.pending);
  replicas.forEach((replica, i) => {
    const incoming = changes.filter((_, j) => j !== i).flat();
    if (i % 2) incoming.reverse();
    replica.receive(...incoming, ...incoming);
  });
}

// Reopening must retain each device's own outbox, even after other writers' changes arrive.
function reopen(replicas: Replica[]) {
  return replicas.map((replica) => {
    const copy = Replica.open(replica.save());
    expect(copy.beats).toEqual(replicas[0].beats);
    expect(copy.pending).toEqual(replica.pending);
    return copy;
  });
}

const order = (r: Replica) => r.beats.map((b) => b.id).join('');

it('reopens Unicode Undo and Redo records in a shared document without a sidecar', () => {
  const caption = JSON.stringify({
    file: digest('audio') + '.caf',
    words: [{ text: 'Día de rodaje 🎬 أهلاً', t0: 0, t1: 1 }],
  });
  const prior = {
    version: 1,
    past: [{ kind: 'added', ids: ['A'], taken: null }],
    future: [{ kind: 'narrationCaption', takeId: 'audio', before: null, after: caption }],
  };
  const original = Replica.create({
    id: 'shoot',
    title: 'Interview',
    beats: [beat('A')],
    priorHistory: JSON.stringify(prior),
    writerId: 'phone',
  });
  const [seed, ...updates] = original.save().files.values();
  const peer = Replica.fromUpdate(seed);
  peer.receive(...updates);
  const saved = Replica.open(peer.save()).save();
  const expected = { ...prior, assets: [digest('audio') + '.caf'] };
  expect(parseManifest(saved.yaml).priorHistory).toEqual(expected);
  expect(parseManifest(saved.yaml).undoByWriter?.phone).toEqual(expected);
});

it('recovers an out-of-order trim on the Mac and undoes just that local command on Phone 1', () => {
  const [one, two, mac] = devices();
  one.placeAfter('E', null);
  one.trim('B', 2000, 8000);
  two.rename('B', 'Arrival');
  two.insertAfter(beat('F'), 'C');
  mac.caption('C', 'Corrected');

  const [move, trim] = one.pending;
  const [rename, insert] = two.pending;
  const [caption] = mac.pending;
  mac.receive(trim);
  expect(mac.beat('B').startMs).toBe(0);
  const restarted = Replica.open(mac.save());
  expect(restarted.pending).toEqual([caption]);
  restarted.receive(insert, move, rename, move);
  one.receive(caption, rename, insert, caption);
  two.receive(move, caption, trim, move);

  const peers = [one, two, restarted];
  for (const peer of peers) {
    expect(order(peer)).toBe('EABCFD');
    expect(peer.beat('B')).toMatchObject({ title: 'Arrival', startMs: 2000, endMs: 8000 });
    expect(peer.beat('C').caption).toBe('Corrected');
    expect(peer.beats).toEqual(one.beats);
  }
  expect(peers.map((r) => r.pending.length)).toEqual([2, 2, 1]);
  const before = one.beats;
  one.undo();
  const undo = one.pending[2];
  two.receive(undo);
  restarted.receive(undo);
  const expected = before.map((b) =>
    b.id === 'B' ? { ...b, startMs: 0, endMs: 10000, durationMs: 10000 } : b,
  );
  for (const peer of reopen(peers)) expect(peer.beats).toEqual(expected);
});

it('selects one concurrent placement and accepts another insert at the winning position', () => {
  const [one, two, mac] = devices();
  one.placeAfter('B', null);
  two.placeAfter('B', 'E');
  exchange([one, two, mac]);
  expect(['BACDE', 'ACDEB']).toContain(order(mac));
  mac.insertAfter(beat('F'), 'B');
  exchange([one, two, mac]);
  for (const peer of reopen([one, two, mac])) expect(['BFACDE', 'ACDEBF']).toContain(order(peer));
});

it('keeps both same-gap inserts once in the same order', () => {
  const peers = devices();
  peers[0].insertAfter(beat('F'), 'C');
  peers[1].insertAfter(beat('G'), 'C');
  exchange(peers);
  for (const peer of reopen(peers)) expect(['ABCFGDE', 'ABCGFDE']).toContain(order(peer));
});

it('keeps a deleted beat hidden after a concurrent move and retains the other edit for recovery', () => {
  const peers = devices();
  peers[0].remove('B');
  peers[1].placeAfter('B', 'E');
  peers[2].rename('B', 'Keep me');
  exchange(peers);
  for (const peer of reopen(peers)) {
    expect(order(peer)).toBe('ACDE');
    expect(peer.beat('B')).toMatchObject({ title: 'Keep me', assetId: 'asset-B' });
  }
});

it('previews the last agreed range and keeps a late proposal after a partial resolution', () => {
  const [one, two, mac] = devices();
  one.trim('B', 1000, 9000);
  exchange([one, two, mac]);
  one.trim('B', 2000, 8000);
  two.trim('B', 3000, 7000);
  mac.trim('B', 4000, 6000);
  exchange([one, two]);
  const [restored] = reopen([one, two]);
  const cut = restored.beat('B');
  expect(cut).toMatchObject({ startMs: 1000, endMs: 9000 });
  expect(cut.conflicts.map((c) => [c.startMs, c.endMs]).sort()).toEqual([
    [2000, 8000],
    [3000, 7000],
  ]);
  restored.trim('B', 2500, 7500);
  expect(restored.beat('B').conflicts).toEqual([]);
  const all = [restored, two, mac];
  exchange(all);
  for (const peer of reopen(all)) {
    const late = peer.beat('B');
    expect(late).toMatchObject({ startMs: 1000, endMs: 9000 });
    expect(late.conflicts.map((c) => [c.startMs, c.endMs]).sort()).toEqual([
      [2500, 7500],
      [4000, 6000],
    ]);
  }
});

it('preserves pending order and rejects duplicate or untracked history IDs', () => {
  const seed = parseManifest(seedReplica().save().yaml);
  const history = Array.from({ length: 128 }, (_, index) => digest(String(index)));
  const pending = [...history].reverse();
  const revision = digest([...history].sort().join(''));
  const manifest = { ...seed, history, pending, revision };
  expect(parseManifest(stringify(manifest))).toEqual(manifest);

  const [first] = history;
  for (const change of [
    { history: null },
    { history: [], pending: [], revision: digest('') },
    { history: [first, first], pending: [], revision: digest(first + first) },
    { pending: [first, first] },
    { pending: [first, digest('unknown')] },
  ]) {
    expect(() => parseManifest(stringify({ ...manifest, ...change }))).toThrow(
      'Invalid Pulse document history',
    );
  }
});

it('rejects YAML and referenced history that no longer agree', () => {
  const saved = seedReplica().save();
  expect(() =>
    Replica.open({ ...saved, yaml: saved.yaml.replace('title: Pulse', 'title: Changed') }),
  ).toThrow('Document and history disagree');
  saved.files.clear();
  expect(() => Replica.open(saved)).toThrow('Missing or damaged update');
});
