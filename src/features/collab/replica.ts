import { toHexString } from 'lib0/buffer';
import { equalityDeep } from 'lib0/function';
import { digest as sha256 } from 'lib0/hash/sha256';
import { uuidv4 } from 'lib0/random';
import { encodeUtf8 } from 'lib0/string';
import { parse, stringify } from 'yaml';
import * as Y from 'yjs';

import { playbackDuration } from './editor-metadata';

type Placement = { beatId: string; token: string };
type Cut = { id: string; startMs: number; endMs: number; observed: string[] };
export type Owner = { id: string; name: string };
export type BeatInput = {
  editor?: string;
  startMs?: number;
  endMs?: number;
  id: string;
  title: string;
  assetId: string;
  sourceDurationMs: number;
  caption?: string;
};
export type Saved = { yaml: string; files: Map<string, Uint8Array> };
export type Manifest = {
  format: 'pulse-document';
  version: 1;
  id: string;
  title: string;
  owner?: Owner;
  editor?: string;
  revision: string;
  beats: ReturnType<Replica['beat']>[];
  history: string[];
  pending: string[];
};

export const digest = (data: string | Uint8Array) =>
  toHexString(sha256(typeof data === 'string' ? encodeUtf8(data) : data));

// Validate all disk references before passing a single name to the filesystem.
export function parseManifest(yaml: string): Manifest {
  const m = parse(yaml, { maxAliasCount: 0 }) as Manifest;
  if (m?.format !== 'pulse-document' || m.version !== 1)
    throw new Error('Unsupported Pulse document version');
  if (
    typeof m.id !== 'string' ||
    !m.id ||
    typeof m.title !== 'string' ||
    (m.owner !== undefined &&
      (!m.owner ||
        typeof m.owner.id !== 'string' ||
        !/^[0-9a-f]{32}$/.test(m.owner.id) ||
        typeof m.owner.name !== 'string' ||
        !m.owner.name.trim() ||
        m.owner.name.length > 60)) ||
    (m.editor !== undefined && typeof m.editor !== 'string') ||
    !Array.isArray(m.beats) ||
    !Array.isArray(m.history) ||
    !m.history.length ||
    !Array.isArray(m.pending) ||
    m.history.some((key) => typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) ||
    new Set(m.history).size !== m.history.length ||
    new Set(m.pending).size !== m.pending.length ||
    m.pending.some((key) => typeof key !== 'string' || !m.history.includes(key)) ||
    digest([...m.history].sort().join('')) !== m.revision
  )
    throw new Error('Invalid Pulse document history');
  return m;
}

// Each proposal supersedes only the proposals its author actually saw. Walk back to the
// last common cut when two unobserved proposals coexist, including a late third choice.
function choices(cuts: Cut[], sourceDurationMs: number) {
  const heads = (all: Cut[]) =>
    all.filter((c) => !all.some((other) => other.observed.includes(c.id)));
  let current = heads(cuts);
  const conflicts = current.length > 1 ? current : [];
  while (current.length > 1) {
    current = heads(cuts.filter((c) => current.every((head) => head.observed.includes(c.id))));
  }
  const { startMs, endMs } = current[0] ?? { startMs: 0, endMs: sourceDurationMs };
  return { startMs, endMs, durationMs: endMs - startMs, conflicts };
}

export class Replica {
  private readonly doc = new Y.Doc();
  private readonly meta = this.doc.getMap<string>('project');
  private readonly sources =
    this.doc.getMap<Pick<BeatInput, 'assetId' | 'sourceDurationMs' | 'title' | 'editor'>>(
      'sources',
    );
  private readonly inserted = this.doc.getMap<boolean>('inserted');
  private readonly order = this.doc.getArray<Placement>('order');
  private readonly history = new Map<string, Uint8Array>();
  private readonly outbox = new Set<string>();
  private readonly undoManager = new Y.UndoManager(this.doc, {
    trackedOrigins: new Set([this]),
    // Undo removes the insertion. Keep its source available for recovery when a
    // peer has already moved or retitled the beat.
    deleteFilter: (item) => item.parent !== this.sources,
  });

  // A Y.Map assignment discards the concurrent loser, so undoing the winner can
  // leave no placement or title at all. Keep concurrent intents in Yjs order.
  // Undo then removes only this author's intent and reveals the preceding one.
  private current(key: string) {
    const intents = this.doc.getArray<string>(key);
    return intents.length ? intents.get(intents.length - 1) : undefined;
  }

  private record(key: string, value: string) {
    this.doc.getArray<string>(key).push([value]);
  }

  private constructor() {
    this.doc.on('update', (bytes, origin) => {
      if (origin !== this && origin !== this.undoManager) return;
      const key = digest(bytes);
      this.history.set(key, bytes);
      this.outbox.add(key);
    });
  }

  static create({
    id,
    title,
    beats,
    owner,
    editor,
  }: {
    id: string;
    title: string;
    beats: BeatInput[];
    owner?: Owner;
    editor?: string;
  }) {
    if (!id) throw new Error('Missing project ID');
    const seed = new Replica();
    seed.meta.set('id', id);
    seed.meta.set('title', title);
    if (owner) {
      seed.meta.set('ownerId', owner.id);
      seed.meta.set('ownerName', owner.name);
    }
    if (editor) seed.meta.set('editor', editor);
    beats.forEach((beat, i) => seed.insert(beat, beats[i - 1]?.id ?? null));
    const initial = Y.encodeStateAsUpdate(seed.doc);
    seed.history.set(digest(initial), initial);
    return seed;
  }

  private insert(
    {
      id,
      title,
      assetId,
      sourceDurationMs,
      caption,
      editor,
      startMs = 0,
      endMs = sourceDurationMs,
    }: BeatInput,
    after: string | null,
  ) {
    if (
      !id ||
      this.sources.has(id) ||
      !assetId ||
      !Number.isFinite(sourceDurationMs) ||
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs < 0 ||
      endMs > sourceDurationMs ||
      startMs >= endMs ||
      sourceDurationMs <= 0
    ) {
      throw new Error('Invalid or duplicate beat');
    }
    this.place(id, after);
    this.sources.set(id, { assetId, sourceDurationMs, title, ...(editor ? { editor } : {}) });
    if (startMs !== 0 || endMs !== sourceDurationMs) {
      const op = uuidv4();
      this.doc.getMap<Cut>('cuts:' + id).set(op, { id: op, startMs, endMs, observed: [] });
    }
    this.inserted.set(id, true);
    if (caption) this.doc.getText('caption:' + id).insert(0, caption);
  }

  private place(beatId: string, after: string | null) {
    const anchor = after === null ? undefined : this.current('placement:' + after);
    const index =
      after === null ? 0 : this.order.toArray().findIndex((p) => p.token === anchor) + 1;
    if (after !== null && !index) throw new Error('Unknown anchor');
    const token = uuidv4();
    this.order.insert(index, [{ beatId, token }]);
    this.record('placement:' + beatId, token);
  }

  private edit(command: () => void) {
    this.undoManager.stopCapturing();
    this.doc.transact(command, this);
  }

  insertAfter(beat: BeatInput, after: string | null) {
    this.edit(() => this.insert(beat, after));
  }

  renameProject(title: string) {
    this.edit(() => this.record('project-title', title));
  }

  placeAfter(id: string, after: string | null) {
    if (!this.sources.has(id)) throw new Error('Unknown beat');
    this.edit(() => this.place(id, after));
  }

  rename(id: string, title: string) {
    this.edit(() => this.record('title:' + id, title));
  }

  caption(id: string, text: string) {
    this.edit(() => this.doc.getText('caption:' + id).insert(0, text));
  }

  setCaption(id: string, text: string) {
    if (!this.sources.has(id)) throw new Error('Unknown beat');
    const caption = this.doc.getText('caption:' + id);
    const prior = caption.toString();
    if (prior === text) return;
    // Keep unchanged runs and their Yjs identity so independent edits still merge.
    const before = Array.from(prior),
      after = Array.from(text);
    let start = 0,
      end = 0;
    while (start < before.length && before[start] === after[start]) start++;
    while (
      end < Math.min(before.length, after.length) - start &&
      before[before.length - 1 - end] === after[after.length - 1 - end]
    )
      end++;
    const offset = before.slice(0, start).join('').length;
    const remove = before.slice(start, before.length - end).join('').length;
    const insert = after.slice(start, after.length - end).join('');
    this.edit(() => {
      if (remove) caption.delete(offset, remove);
      if (insert) caption.insert(offset, insert);
    });
  }

  get canUndo() {
    return this.undoManager.canUndo();
  }
  get canRedo() {
    return this.undoManager.canRedo();
  }

  remove(id: string) {
    this.edit(() => this.doc.getArray<boolean>('deleted:' + id).push([true]));
  }

  trim(id: string, startMs: number, endMs: number) {
    const source = this.sources.get(id);
    if (
      !source ||
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs < 0 ||
      startMs >= endMs ||
      endMs > source.sourceDurationMs
    )
      throw new Error('Invalid trim');
    const cuts = this.doc.getMap<Cut>('cuts:' + id);
    const op = uuidv4();
    const observed = [...cuts.keys()].sort();
    this.edit(() => cuts.set(op, { id: op, startMs, endMs, observed }));
  }

  undo() {
    this.undoManager.undo();
  }

  redo() {
    this.undoManager.redo();
  }

  beat(id: string) {
    const source = this.sources.get(id);
    if (!source) throw new Error('Unknown beat');
    const cuts = this.doc.getMap<Cut>('cuts:' + id);
    const cut = choices(
      [...cuts.keys()].sort().map((k) => cuts.get(k)!),
      source.sourceDurationMs,
    );
    return {
      id,
      ...source,
      title: this.current('title:' + id) ?? source.title,
      caption: this.doc.getText('caption:' + id).toString(),
      ...cut,
      durationMs: playbackDuration(source.editor, cut.startMs, cut.endMs),
    };
  }

  get beats() {
    return this.order
      .toArray()
      .filter(
        ({ beatId, token }) =>
          this.inserted.has(beatId) &&
          this.current('placement:' + beatId) === token &&
          this.doc.getArray<boolean>('deleted:' + beatId).length === 0,
      )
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

  // Call only for keys named by a durable receipt for this project.
  acknowledge(keys: readonly string[]) {
    for (const key of keys) this.outbox.delete(key);
  }

  // Merge encoded records, not the visible Y.Doc. Some received records may
  // still be waiting for a predecessor. Pending records keep their receipt IDs.
  compact() {
    const received = [...this.history].filter(([key]) => !this.outbox.has(key));
    if (received.length < 2) return;
    const merged = Y.mergeUpdates(received.map(([, bytes]) => bytes));
    for (const [key] of received) this.history.delete(key);
    this.history.set(digest(merged), merged);
  }

  private manifest(): Manifest {
    const history = [...this.history.keys()];
    return {
      format: 'pulse-document',
      version: 1,
      id: this.meta.get('id')!,
      ...(this.meta.has('ownerId')
        ? { owner: { id: this.meta.get('ownerId')!, name: this.meta.get('ownerName')! } }
        : {}),
      ...(this.meta.has('editor') ? { editor: this.meta.get('editor')! } : {}),
      title: this.current('project-title') ?? this.meta.get('title')!,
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

  static fromUpdate(update: Uint8Array) {
    const replica = new Replica();
    replica.receive(update);
    return replica;
  }

  update(key: string) {
    const record = this.history.get(key);
    if (!record) throw new Error('Unknown Pulse update');
    return record.slice();
  }

  static open({ yaml, files }: Saved) {
    const m = parseManifest(yaml);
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
    if (!equalityDeep(m, replica.manifest())) throw new Error('Document and history disagree');
    return replica;
  }
}
