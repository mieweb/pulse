import { toHexString } from 'lib0/buffer';
import { equalityDeep } from 'lib0/function';
import { digest as sha256 } from 'lib0/hash/sha256';
import { uuidv4 } from 'lib0/random';
import { encodeUtf8 } from 'lib0/string';
import { parse, stringify } from 'yaml';
import * as Y from 'yjs';

import { beatDelta, beatSettings, projectDelta, projectSettings } from './editor-delta';
import { checkedBeat, playbackDuration } from './editor-metadata';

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
export type EditorRevision = Pick<Manifest, 'id' | 'title' | 'editor'> & {
  beats: Omit<Manifest['beats'][number], 'durationMs' | 'conflicts'>[];
  history?: readonly string[];
  writerId?: string;
  submission?: string;
};

type Source = Pick<BeatInput, 'assetId' | 'sourceDurationMs' | 'title' | 'editor'>;
type Replacement = Source & { token: string; startMs: number; endMs: number };

// Longest subsequence still in the old order. Moving a single beat should
// publish one placement, leaving other editors' unrelated moves untouched.
function unchangedOrder(before: Map<string, number>, after: EditorRevision['beats']) {
  const tails: number[] = [];
  const prior: number[] = [];
  for (const [index, beat] of after.entries()) {
    const position = before.get(beat.id);
    if (position === undefined) continue;
    let low = 0,
      high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (before.get(after[tails[mid]].id)! < position) low = mid + 1;
      else high = mid;
    }
    prior[index] = tails[low - 1];
    tails[low] = index;
  }
  const kept = new Set<string>();
  for (let i = tails.at(-1); i !== undefined; i = prior[i]) kept.add(after[i].id);
  return kept;
}

export const digest = (data: string | Uint8Array) =>
  toHexString(sha256(typeof data === 'string' ? encodeUtf8(data) : data));

// Validate all disk references before passing a single name to the filesystem.
export function parseManifest(yaml: string): Manifest {
  const m = parse(yaml, { maxAliasCount: 0 }) as Manifest;
  if (m?.format !== 'pulse-document' || m.version !== 1)
    throw new Error('Unsupported Pulse document version');
  const historyIds = Array.isArray(m.history) ? new Set(m.history) : null;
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
    !historyIds?.size ||
    historyIds.size !== m.history.length ||
    !Array.isArray(m.pending) ||
    m.history.some((key) => typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) ||
    new Set(m.pending).size !== m.pending.length ||
    m.pending.some((key) => typeof key !== 'string' || !historyIds.has(key)) ||
    digest([...m.history].sort().join('')) !== m.revision
  )
    throw new Error('Invalid Pulse document history');
  return m;
}

// Each proposal supersedes only the proposals its author actually saw. Walk back to the
// last common cut when two unobserved proposals coexist, including a late third choice.
function choices(cuts: Cut[], source: Source | Replacement) {
  const heads = (all: Cut[]) =>
    all.filter((c) => !all.some((other) => other.observed.includes(c.id)));
  let current = heads(cuts);
  const conflicts = current.length > 1 ? current : [];
  while (current.length > 1) {
    current = heads(cuts.filter((c) => current.every((head) => head.observed.includes(c.id))));
  }
  const { startMs, endMs } =
    current[0] ?? ('token' in source ? source : { startMs: 0, endMs: source.sourceDurationMs });
  return { startMs, endMs, durationMs: endMs - startMs, conflicts };
}

export class Replica {
  private readonly doc = new Y.Doc();
  private readonly meta = this.doc.getMap<string>('project');
  private readonly sources = this.doc.getMap<Source>('sources');
  private readonly settings = this.doc.getArray<ReturnType<typeof projectDelta>>('project-edits');
  private readonly submissions = this.doc.getMap<boolean>('editor-submissions');
  private readonly inserted = this.doc.getMap<boolean>('inserted');
  private readonly order = this.doc.getArray<Placement>('order');
  private readonly history = new Map<string, Uint8Array>();
  private readonly outbox = new Set<string>();
  private readonly undoManager = new Y.UndoManager(this.doc, {
    trackedOrigins: new Set([this]),
    // Undo removes the insertion. Keep its source available for recovery when a
    // peer has already moved or retitled the beat.
    deleteFilter: (item) => item.parent !== this.sources && item.parent !== this.submissions,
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

  private observed(history: readonly string[]) {
    const base = new Replica();
    for (const key of history) base.receive(this.update(key));
    if (base.meta.get('id') !== this.meta.get('id')) throw new Error('Missing editor baseline.');
    return base;
  }

  atHistory(history: readonly string[]) {
    return this.observed(history).manifest();
  }

  get initialEditor() {
    return this.meta.get('editor');
  }

  private source(id: string): Source | Replacement {
    const revisions = this.doc.getArray<Replacement>('replacements:' + id);
    const source = revisions.length ? revisions.get(revisions.length - 1) : this.sources.get(id);
    if (!source) throw new Error('Unknown beat');
    return source;
  }

  private cuts(id: string, source: Source | Replacement) {
    return this.doc.getMap<Cut>(
      'token' in source ? 'replacement-cuts:' + source.token : 'cuts:' + id,
    );
  }

  private edits(id: string, source: Source | Replacement) {
    return this.doc.getArray<ReturnType<typeof beatDelta>>(
      'token' in source ? 'replacement-edits:' + source.token : 'editor:' + id,
    );
  }

  private planBeat(
    before: EditorRevision['beats'][number],
    after: EditorRevision['beats'][number],
    changes: (() => void)[],
  ) {
    const { id, title, assetId, sourceDurationMs, startMs, endMs, editor } = after;
    if (!this.sources.has(id)) throw new Error('Unknown beat');
    if (before.title !== title) changes.push(() => this.record('title:' + id, title));
    if (before.caption !== after.caption) changes.push(() => this.setCaption(id, after.caption));
    const newSource = before.assetId !== assetId || before.sourceDurationMs !== sourceDurationMs;
    const trimmed = before.startMs !== startMs || before.endMs !== endMs;
    if (!newSource && !trimmed && before.editor === editor) return;
    const source = this.source(id);
    const next = checkedBeat(after);
    const old = before.editor === editor ? next : checkedBeat(before);
    if (
      newSource ||
      !equalityDeep(old?.edit?.baseWindow, next?.edit?.baseWindow) ||
      !!old?.bakedFrom !== !!next?.bakedFrom
    ) {
      // Replacing a recording or splitting it changes the allowed source
      // window. A concurrent trim of the old window cannot address this one.
      const replacement = {
        token: uuidv4(),
        title: source.title,
        assetId,
        sourceDurationMs,
        startMs,
        endMs,
        ...(editor && { editor }),
      };
      changes.push(() => this.doc.getArray<Replacement>('replacements:' + id).push([replacement]));
      return;
    }
    if (next && editor !== before.editor) {
      const edits = this.edits(id, source);
      const delta = beatDelta(source.editor || edits.length ? old : undefined, next);
      if (delta.edit || Object.keys(delta.fields).length) changes.push(() => edits.push([delta]));
    }
    if (trimmed) changes.push(() => this.trim(id, startMs, endMs));
  }

  /** Publish one ordinary-editor save, never an entire replacement project. */
  applyEditor(before: EditorRevision, after: EditorRevision) {
    if (before.id !== this.meta.get('id') || after.id !== before.id)
      throw new Error('Wrong Pulse.');
    const { history, submission } = before;
    if (submission && this.submissions.has(submission)) return;
    if (
      history &&
      (history.length !== this.history.size || history.some((key) => !this.history.has(key)))
    ) {
      // Disk writes and media staging can race a received update. Generate our
      // change against what this editor saw, so a new trim remains concurrent
      // and unobserved caption characters and placements survive.
      const base = this.observed(history);
      base.applyEditor({ ...before, history: undefined }, after);
      this.undoManager.stopCapturing();
      for (const update of base.pending) Y.applyUpdate(this.doc, update, this);
      return;
    }
    const positions = new Map(before.beats.map((b, i) => [b.id, i]));
    const live = new Set(after.beats.map((b) => b.id));
    if (positions.size !== before.beats.length || live.size !== after.beats.length)
      throw new Error('Duplicate editor beat.');
    // A Yjs transaction batches updates but cannot roll back a thrown error.
    // Validate and prepare all changed fields before writing the first one.
    const changes: (() => void)[] = [];
    if (submission) changes.push(() => this.submissions.set(submission, true));
    if (before.title !== after.title) changes.push(() => this.record('project-title', after.title));
    if (after.editor !== undefined && after.editor !== before.editor) {
      const delta = projectDelta(
        this.initialEditor || this.settings.length ? before.editor : undefined,
        after.editor,
      );
      if (delta.takes.length || Object.keys(delta.fields).length)
        changes.push(() => this.settings.push([delta]));
    }
    const writer = before.writerId ?? 'editor';
    // Keep a distinct callback scope for deferred writes on Hermes.
    positions.forEach((_, id) => {
      if (!live.has(id))
        changes.push(() => this.doc.getArray<string>('deleted:' + id).push([writer]));
    });
    const kept = unchangedOrder(positions, after.beats);
    after.beats.forEach((beat, index) => {
      const { id } = beat;
      if (!id || !beat.assetId) throw new Error('Invalid editor beat.');
      const anchor = after.beats[index - 1]?.id ?? null;
      const prior = positions.get(id);
      if (prior !== undefined) {
        if (!kept.has(id)) changes.push(() => this.place(id, anchor));
        this.planBeat(before.beats[prior], beat, changes);
      } else if (this.sources.has(id)) {
        // Undo a local removal without resurrecting a concurrent deletion
        // by someone else or overwriting their edits to this hidden beat.
        changes.push(() => {
          const deletions = this.doc.getArray<string | boolean>('deleted:' + id);
          for (let i = deletions.length - 1; i >= 0; i--)
            if (deletions.get(i) === writer) deletions.delete(i);
          this.place(id, anchor);
        });
      } else {
        checkedBeat(beat);
        changes.push(() => this.insert(beat, anchor));
      }
    });
    if (changes.length) this.edit(() => changes.forEach((apply) => apply()));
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
    const source = this.source(id);
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs < 0 ||
      startMs >= endMs ||
      endMs > source.sourceDurationMs
    )
      throw new Error('Invalid trim');
    const cuts = this.cuts(id, source);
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
    const source = this.source(id);
    const editor = beatSettings(source.editor, this.edits(id, source).toArray());
    const cuts = this.cuts(id, source);
    const cut = choices(
      [...cuts.keys()].sort().map((k) => cuts.get(k)!),
      source,
    );
    return {
      id,
      assetId: source.assetId,
      sourceDurationMs: source.sourceDurationMs,
      ...(editor !== undefined && { editor }),
      title: this.current('title:' + id) ?? source.title,
      caption: this.doc.getText('caption:' + id).toString(),
      ...cut,
      durationMs: playbackDuration(editor, cut.startMs, cut.endMs),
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
    const editor = projectSettings(this.initialEditor, this.settings.toArray());
    return {
      format: 'pulse-document',
      version: 1,
      id: this.meta.get('id')!,
      ...(this.meta.has('ownerId')
        ? { owner: { id: this.meta.get('ownerId')!, name: this.meta.get('ownerName')! } }
        : {}),
      ...(editor !== undefined && { editor }),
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
