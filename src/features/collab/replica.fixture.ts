// In-memory experiment only. A package contains readable YAML and the exact updates it references.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import * as Y from 'yjs';

type Placement = { beatId: string; token: string };
type Cut = { id: string; startMs: number; endMs: number; observed: string[] };
type Saved = { yaml: string; files: Map<string, Uint8Array> };
export type Manifest = {
  version: 1;
  id: string;
  title: string;
  revision: string;
  beats: ReturnType<Replica['beat']>[];
  history: string[];
  pending: string[];
};

const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

// Each proposal supersedes only the proposals its author actually saw. Walk back to the
// last common cut when two unobserved proposals coexist, including a late third choice.
function choices(cuts: Cut[]) {
  const heads = (all: Cut[]) =>
    all.filter((c) => !all.some((other) => other.observed.includes(c.id)));
  let current = heads(cuts);
  const conflicts = current.length > 1 ? current : [];
  while (current.length > 1) {
    current = heads(cuts.filter((c) => current.every((head) => head.observed.includes(c.id))));
  }
  const { startMs, endMs } = current[0] ?? { startMs: 0, endMs: 10_000 };
  return { startMs, endMs, durationMs: endMs - startMs, conflicts };
}

export class Replica {
  private readonly doc = new Y.Doc();
  private readonly meta = this.doc.getMap<string>('project');
  private readonly titles = this.doc.getMap<string>('titles');
  private readonly order = this.doc.getArray<Placement>('order');
  private readonly active = this.doc.getMap<string>('active');
  private readonly deleted = this.doc.getMap<boolean>('deleted');
  private readonly history = new Map<string, Uint8Array>();
  private readonly outbox = new Set<string>();
  private readonly undoManager = new Y.UndoManager(this.doc, { trackedOrigins: new Set([this]) });

  private constructor() {
    this.doc.on('update', (bytes, origin) => {
      if (origin !== this && origin !== this.undoManager) return;
      const key = digest(bytes);
      this.history.set(key, bytes);
      this.outbox.add(key);
    });
  }

  static seed(id = 'pulse', title = 'Pulse', ids = ['A', 'B', 'C', 'D', 'E']) {
    const seed = new Replica();
    seed.meta.set('id', id);
    seed.meta.set('title', title);
    ids.forEach((beatId, i) => seed.place(beatId, ids[i - 1] ?? null));
    const initial = Y.encodeStateAsUpdate(seed.doc);
    seed.history.set(digest(initial), initial);
    return seed;
  }

  private place(beatId: string, after: string | null) {
    const index =
      after === null
        ? 0
        : this.order.toArray().findIndex((p) => p.token === this.active.get(after)) + 1;
    if (after !== null && !index) throw new Error('Unknown anchor');
    if (!this.titles.has(beatId)) this.titles.set(beatId, beatId);
    const token = randomUUID();
    this.order.insert(index, [{ beatId, token }]);
    this.active.set(beatId, token);
  }

  private edit(command: () => void) {
    this.undoManager.stopCapturing();
    this.doc.transact(command, this);
  }

  placeAfter(id: string, after: string | null) {
    this.edit(() => this.place(id, after));
  }

  rename(id: string, title: string) {
    this.edit(() => this.titles.set(id, title));
  }

  caption(id: string, text: string) {
    this.edit(() => this.doc.getText('caption:' + id).insert(0, text));
  }

  remove(id: string) {
    this.edit(() => this.deleted.set(id, true));
  }

  trim(id: string, startMs: number, endMs: number) {
    const cuts = this.doc.getMap<Cut>('cuts:' + id);
    const op = randomUUID();
    const observed = [...cuts.keys()].sort();
    this.edit(() => cuts.set(op, { id: op, startMs, endMs, observed }));
  }

  undo() {
    this.undoManager.undo();
  }

  beat(id: string) {
    const cuts = this.doc.getMap<Cut>('cuts:' + id);
    return {
      id,
      title: this.titles.get(id)!,
      assetId: 'asset-' + id,
      caption: this.doc.getText('caption:' + id).toString(),
      ...choices([...cuts.keys()].sort().map((k) => cuts.get(k)!)),
    };
  }

  get beats() {
    return this.order
      .toArray()
      .filter(({ beatId, token }) => this.active.get(beatId) === token && !this.deleted.get(beatId))
      .map(({ beatId }) => this.beat(beatId));
  }

  get pending() {
    return [...this.outbox].map((key) => this.history.get(key)!);
  }

  receive(...updates: Uint8Array[]) {
    for (const bytes of updates) {
      // A dependent update may produce no Yjs event until its predecessor arrives.
      const copy = new Uint8Array(bytes);
      this.history.set(digest(copy), copy);
      Y.applyUpdate(this.doc, copy);
    }
  }

  private manifest(): Manifest {
    const history = [...this.history.keys()];
    return {
      version: 1,
      id: this.meta.get('id')!,
      title: this.meta.get('title')!,
      revision: digest([...history].sort().join('')),
      beats: this.beats,
      history,
      pending: [...this.outbox],
    };
  }

  save(): Saved {
    return {
      yaml: stringify(this.manifest()),
      files: new Map([...this.history].map(([key, bytes]) => [key, bytes.slice()])),
    };
  }

  static open({ yaml, files }: Saved) {
    const m = parse(yaml) as Manifest;
    const replica = new Replica();
    for (const key of m.history) {
      const bytes = files.get(key);
      if (!bytes || digest(bytes) !== key) throw new Error('Missing or damaged update');
      replica.receive(bytes);
    }
    for (const key of m.pending) {
      if (!replica.history.has(key)) throw new Error('Unknown pending update');
      replica.outbox.add(key);
    }
    if (!isDeepStrictEqual(m, replica.manifest())) throw new Error('Document and history disagree');
    return replica;
  }
}
