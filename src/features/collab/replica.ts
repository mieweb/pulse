import { toHexString } from 'lib0/buffer';
import { equalityDeep } from 'lib0/function';
import { digest as sha256 } from 'lib0/hash/sha256';
import { uuidv4 } from 'lib0/random';
import { decodeUtf8, encodeUtf8 } from 'lib0/string';
import { parse, stringify } from 'yaml';
import * as Y from 'yjs';

import { HISTORY_MAX_JSON_BYTES } from '@/db/persisted-history';
import { beatDelta, beatSettings, projectDelta, projectSettings } from './editor-delta';
import { checkedBeat, playbackDuration } from './editor-metadata';
import { decodePortableHistory, type PortableHistory } from './portable-history';
import { timelineChange } from './timeline-change';
import {
  activityEntry,
  archivedBeat,
  checkAnchors,
  deletionEntry,
  editorActivity,
  removalAt,
  validateSharedHistory,
  type SharedActivity,
  type SharedArchive,
  type SharedRemoval,
} from './shared-activity';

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
  version: 1 | 2;
  id: string;
  title: string;
  owner?: Owner;
  editor?: string;
  revision: string;
  beats: ReturnType<Replica['beat']>[];
  archive?: SharedArchive;
  priorHistory?: InlineHistory;
  priorHistoryPending?: true;
  privateHistoryPending?: true;
  undoByWriter?: Record<string, InlineHistory>;
  undoAt?: Record<string, string>;
  activity?: SharedActivity[];
  history: string[];
  pending: string[];
};
export type EditorRevision = Pick<Manifest, 'id' | 'title' | 'editor'> & {
  beats: Omit<Manifest['beats'][number], 'durationMs' | 'conflicts'>[];
  history?: readonly string[];
  writerId?: string;
  submission?: string;
  removals?: SharedRemoval[];
  undoHistory?: string;
};

export type InlineHistory = PortableHistory & { version: 1 };
type Checkpoint = { writerId: string; parts: string[]; at: string };
const partBytes = 64 * 1024;
const maxHistoryBytes = 5 * HISTORY_MAX_JSON_BYTES;
export const maxSeedBytes = 1_400_000;

function checkWriter(id: string) {
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || id in Object.prototype)
    throw new Error('Invalid history writer.');
}

// The existing wire format concatenates parts before decoding JSON. Put the
// boundaries between steps so dropping the oldest Undo doesn't shift every
// subsequent block. Keep small additions together to avoid a hash per short ID.
function prepareHistory(raw: string) {
  const bytes = encodeUtf8(raw);
  if (bytes.length > maxHistoryBytes) throw new Error('History is too large.');
  decodePortableHistory(raw);
  const chunks: Uint8Array[] = [];
  function split(value: Uint8Array) {
    for (let i = 0; i < value.length; i += partBytes) chunks.push(value.slice(i, i + partBytes));
  }
  function stack(steps: unknown[]) {
    let group = '';
    for (const [index, step] of steps.entries()) {
      const entry = JSON.stringify(step);
      // Keep a multi-block caption or cut independent of its leading comma.
      // Moving it to the head of either stack can then reuse every block.
      if (entry.length > partBytes) {
        if (index) split(encodeUtf8(group + ','));
        split(encodeUtf8(entry));
        group = '';
        continue;
      }
      if (group && group.length + entry.length > 512) {
        split(encodeUtf8(group));
        group = '';
      }
      group += (index ? ',' : '') + entry;
    }
    if (group) split(encodeUtf8(group));
  }
  const { past, future, ...metadata } = JSON.parse(raw);
  split(encodeUtf8(JSON.stringify(metadata).slice(0, -1) + ',"past":['));
  stack(past);
  split(encodeUtf8('],"future":['));
  stack(future);
  split(encodeUtf8(']}'));
  // A large archive with many short steps can exhaust a v1 reader's
  // part-count budget. It still fits the original fixed-size encoding.
  if (chunks.length > maxHistoryBytes / partBytes) {
    chunks.length = 0;
    split(bytes);
  }
  return { chunks, parts: chunks.map(digest) };
}

function checkInlineHistory(history: InlineHistory) {
  const { assets, ...data } = history;
  if (!equalityDeep(decodePortableHistory(JSON.stringify(data)).assets, assets))
    throw new Error('Invalid history recordings.');
}

type Source = Pick<BeatInput, 'assetId' | 'sourceDurationMs' | 'title' | 'editor'>;
type Replacement = Source & { token: string; startMs: number; endMs: number };

// Longest subsequence still in the old order. Moving a single beat should
// publish one placement, leaving other editors' unrelated moves untouched.
export function unchangedOrder(before: Map<string, number>, after: EditorRevision['beats']) {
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

// Match the editable cut, independent of update/receipt order and derived
// playback fields. A checkpoint from before a peer's edit requires a rebase.
export function undoBaseline({
  title,
  editor,
  beats,
}: Pick<EditorRevision, 'title' | 'editor' | 'beats'>) {
  return digest(
    JSON.stringify([
      title,
      editor,
      beats.map((b) => [
        b.id,
        b.title,
        b.assetId,
        b.sourceDurationMs,
        b.startMs,
        b.endMs,
        b.caption,
        b.editor,
      ]),
    ]),
  );
}

// Validate all disk references before passing a single name to the filesystem.
export function parseManifest(yaml: string | object): Manifest {
  const m = (typeof yaml === 'string' ? parse(yaml, { maxAliasCount: 0 }) : yaml) as Manifest;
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
  validateSharedHistory(m);
  if (
    (m.priorHistory !== undefined || m.priorHistoryPending !== undefined) &&
    (!m.activity ||
      m.archive ||
      (m.priorHistoryPending !== undefined &&
        (m.priorHistoryPending !== true || m.priorHistory !== undefined)))
  )
    throw new Error('Invalid shared history.');
  if (m.priorHistory !== undefined) checkInlineHistory(m.priorHistory);
  if (m.undoByWriter !== undefined || m.undoAt !== undefined) {
    if (
      !m.activity ||
      !m.undoByWriter ||
      typeof m.undoByWriter !== 'object' ||
      Array.isArray(m.undoByWriter) ||
      !Object.keys(m.undoByWriter).length ||
      !m.undoAt ||
      typeof m.undoAt !== 'object' ||
      Array.isArray(m.undoAt) ||
      Object.keys(m.undoAt).length !== Object.keys(m.undoByWriter).length
    )
      throw new Error('Invalid history checkpoints.');
    for (const [writer, history] of Object.entries(m.undoByWriter)) {
      checkWriter(writer);
      if (typeof m.undoAt[writer] !== 'string' || !/^[a-f\d]{64}$/.test(m.undoAt[writer]))
        throw new Error('Invalid history baseline.');
      checkInlineHistory(history);
    }
  }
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
  private readonly activity = this.doc.getArray<SharedActivity>('shared-activity');
  private readonly historyParts = this.doc.getMap<Uint8Array>('history-parts');
  private readonly checkpoints = this.doc.getArray<Checkpoint>('undo-checkpoints');
  private editing = false;
  private readonly history = new Map<string, Uint8Array>();
  private readonly outbox = new Set<string>();
  private readonly undoManager = new Y.UndoManager(this.doc, {
    trackedOrigins: new Set([this]),
    // Undo removes the insertion. Keep its source available for recovery when a
    // peer has already moved or retitled the beat.
    deleteFilter: (item) =>
      item.parent !== this.sources &&
      item.parent !== this.submissions &&
      item.parent !== this.activity,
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
      if (origin !== this && origin !== this.undoManager && origin !== this.activity) return;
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
    archive,
    priorHistory,
    writerId,
    shareHistory,
    personal,
  }: {
    id: string;
    title: string;
    beats: BeatInput[];
    owner?: Owner;
    editor?: string;
    archive?: SharedArchive;
    priorHistory?: string;
    writerId?: string;
    shareHistory?: boolean;
    personal?: Pick<Manifest, 'revision' | 'activity'>;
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
    if (priorHistory !== undefined && archive) throw new Error('Duplicate prior history.');
    const prior = priorHistory === undefined ? undefined : prepareHistory(priorHistory);
    if (archive || shareHistory || prior) seed.setHistoryPolicy(archive, prior?.parts);
    // Freeze the pre-invitation journal as an immutable prefix. A guest can make a
    // new edit before all of these blocks arrive without interleaving it with old edits.
    const chunks: Uint8Array[] = [];
    let parts: string[] = [];
    if (personal) {
      const bytes = encodeUtf8(JSON.stringify(personal.activity));
      for (let i = 0; i < bytes.length; i += partBytes) chunks.push(bytes.slice(i, i + partBytes));
      parts = chunks.map(digest);
      seed.meta.set('personal', JSON.stringify({ revision: personal.revision, parts }));
    }
    beats.forEach((beat, i) => seed.insert(beat, beats[i - 1]?.id ?? null));
    const initial = Y.encodeStateAsUpdate(seed.doc);
    seed.history.set(digest(initial), initial);
    // The welcome frame carries only the seed. Normal inventory sync sends the
    // remaining records, which are published together with it on the owner.
    if (prior) seed.writeHistory(prior, writerId);
    if (personal) seed.writeHistory({ chunks, parts });
    return seed;
  }

  /** This is the first Y.Doc in a private Pulse's lifetime. Publish the current
   * replay cursor separately from any older imported history. */
  static collaborate(revision: Manifest, owner: Owner) {
    const { id, title, editor, beats, priorHistory, undoByWriter, undoAt } = revision;
    if (revision.version !== 2 || !revision.activity || revision.owner)
      throw new Error('Expected a private Pulse.');
    const raw = ({ assets: _assets, ...data }: InlineHistory) => JSON.stringify(data);
    const options = {
      id,
      title,
      editor,
      owner,
      shareHistory: true,
      personal: revision,
      priorHistory: priorHistory && raw(priorHistory),
    };
    let result = Replica.create({ ...options, beats });
    if (result.history.values().next().value!.length > maxSeedBytes) {
      // Many individually small transcripts may exceed the welcome frame.
      result = Replica.create({ ...options, beats: [] });
      beats.forEach((beat, i) =>
        result.doc.transact(() => result.insert(beat, beats[i - 1]?.id ?? null), result.activity),
      );
    }
    const current = undoByWriter?.[id];
    if (current) result.writeHistory(prepareHistory(raw(current)), id, undoAt![id]);
    return result;
  }

  get personalOrigin() {
    return this.meta.get('personal');
  }

  /** Earlier private drafts recorded activity labels plus the exact Yjs updates.
   * Recover the original transitions in commit order before switching to YAML. */
  personalActivity() {
    if (this.meta.has('ownerId') || this.historyPolicy === undefined)
      throw new Error('Expected an older private Pulse.');
    const events = this.activity.toArray().map((entry) => ({ ...entry }));
    if (!events.length) return events;
    const replay = new Replica();
    let before: EditorRevision | undefined;
    let count = 0;
    for (const bytes of this.history.values()) {
      replay.receive(bytes);
      if (before && count === replay.activity.length) continue;
      const after = replay.currentCut();
      if (before) {
        const change = timelineChange(before, after);
        if (change) events[count].change = change;
      }
      count = replay.activity.length;
      before = after;
    }
    return events;
  }

  private privateJournal() {
    if (!this.personalOrigin) return [];
    const { revision, parts } = JSON.parse(this.personalOrigin);
    if (
      typeof revision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(revision) ||
      !Array.isArray(parts) ||
      !parts.length
    )
      throw new Error('Invalid Pulse history.');
    const raw = this.readParts(parts);
    if (raw === undefined) return;
    const entries: SharedActivity[] = JSON.parse(raw);
    if (!Array.isArray(entries)) throw new Error('Invalid Pulse history.');
    return entries;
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

  private edit(command: () => void, activity: () => SharedActivity[]) {
    // applyEditor can call trim and setCaption inside its transaction. The outer
    // submission already describes these changes and owns their single Undo step.
    if (this.editing) return command();
    const entries = this.historyPolicy === undefined ? [] : activity();
    const before = entries.length && this.initialEditor ? this.currentCut() : undefined;
    this.undoManager.stopCapturing();
    this.editing = true;
    try {
      this.doc.transact(() => {
        command();
        if (before) {
          const change = timelineChange(before, this.currentCut());
          if (change) entries[0] = { ...entries[0], change };
        }
        if (entries.length) this.activity.push(entries);
      }, this);
    } finally {
      this.editing = false;
    }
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

  get historyPolicy() {
    return this.meta.get('sharedHistory');
  }

  private setHistoryPolicy(archive?: SharedArchive, parts?: string[]) {
    validateSharedHistory({ archive, activity: [] });
    this.meta.set('sharedHistory', JSON.stringify(parts ?? archive ?? null));
  }

  /** An owner can opt an existing document in once. As with appending activity
   * after replay, this update is durable and sent to peers, but never undoable. */
  enableHistory(archive?: SharedArchive | string, writerId?: string) {
    if (this.historyPolicy !== undefined) throw new Error('This Pulse already shares its history.');
    const prior = typeof archive === 'string' ? prepareHistory(archive) : undefined;
    this.doc.transact(
      () => this.setHistoryPolicy(typeof archive === 'string' ? undefined : archive, prior?.parts),
      this.activity,
    );
    if (prior) this.writeHistory(prior, writerId);
  }

  saveHistory(writerId: string, raw: string) {
    if (this.historyPolicy === undefined) throw new Error('This Pulse does not share history.');
    checkWriter(writerId);
    this.writeHistory(prepareHistory(raw), writerId);
  }

  private currentCut() {
    return {
      id: this.meta.get('id')!,
      title: this.current('project-title') ?? this.meta.get('title')!,
      editor: projectSettings(this.initialEditor, this.settings.toArray()),
      beats: this.beats,
    };
  }

  private currentBaseline() {
    return undoBaseline(this.currentCut());
  }

  private writeHistory(
    { chunks, parts }: ReturnType<typeof prepareHistory>,
    writerId?: string,
    at = this.currentBaseline(),
  ) {
    if (writerId !== undefined) {
      checkWriter(writerId);
      const previous = this.checkpoints
        .toArray()
        .reverse()
        .find((entry) => entry.writerId === writerId);
      if (previous?.at === at && equalityDeep(previous.parts, parts)) return;
    }
    // Only new parts count towards a batch. A cursor-only Undo/Redo still
    // publishes its pointer, after all its parts, outside tracked Undo.
    const batch = new Map<string, Uint8Array>();
    let size = 0;
    const publish = (last: boolean) => {
      this.doc.transact(() => {
        for (const [key, value] of batch) this.historyParts.set(key, value);
        if (last && writerId !== undefined) this.checkpoints.push([{ writerId, parts, at }]);
      }, this.activity);
      batch.clear();
      size = 0;
    };
    for (const [index, key] of parts.entries()) {
      if (this.historyParts.has(key) || batch.has(key)) continue;
      const value = chunks[index];
      if (size + value.length > 512 * 1024) publish(false);
      batch.set(key, value);
      size += value.length;
    }
    publish(true);
  }

  private readHistory(parts: string[]): InlineHistory | undefined {
    if (!Array.isArray(parts) || !parts.length || parts.length > maxHistoryBytes / partBytes)
      throw new Error('Invalid history size.');
    const raw = this.readParts(parts);
    if (raw === undefined) return;
    const { assets } = decodePortableHistory(raw);
    return { ...JSON.parse(raw), assets };
  }

  private readParts(parts: string[]) {
    const chunks: Uint8Array[] = [];
    for (const key of parts) {
      if (typeof key !== 'string' || !/^[a-f\d]{64}$/.test(key))
        throw new Error('Invalid history part.');
      const bytes = this.historyParts.get(key);
      if (bytes === undefined) continue;
      if (!(bytes instanceof Uint8Array) || bytes.length > partBytes || digest(bytes) !== key)
        throw new Error('Damaged history part.');
      chunks.push(bytes);
    }
    // A guest can persist and acknowledge any prefix before reconnecting.
    if (chunks.length !== parts.length) return;
    const bytes = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return decodeUtf8(bytes);
  }

  private writerHistory() {
    const writers = new Map<string, InlineHistory>();
    const baselines = new Map<string, string>();
    for (const { writerId, parts, at } of this.checkpoints.toArray().reverse()) {
      checkWriter(writerId);
      if (writers.has(writerId)) continue;
      const history = this.readHistory(parts);
      if (history) {
        writers.set(writerId, history);
        baselines.set(writerId, at);
      }
    }
    return writers.size
      ? { undoByWriter: Object.fromEntries(writers), undoAt: Object.fromEntries(baselines) }
      : undefined;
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
    const { writerId, submission } = before;
    if (submission && this.submissions.has(submission)) return;
    const { undoHistory, ...edits } = after;
    let checkpoint;
    if (undoHistory !== undefined) {
      if (!writerId || this.historyPolicy === undefined)
        throw new Error('This Pulse does not share history.');
      checkWriter(writerId);
      checkpoint = prepareHistory(undoHistory);
    }
    // Materializing settings can reorder JSON fields. Fingerprint the actual
    // result on the writer's observed cut, excluding unobserved peer edits.
    const applied = this.applyChanges(before, edits);
    // A returning guest still edits against the cut it saw before the owner
    // enabled history. That older replica can't record activity. Publish its
    // verified deletion receipts on the upgraded document without changing the cut.
    if (
      this.historyPolicy !== undefined &&
      applied.historyPolicy === undefined &&
      edits.removals?.length
    ) {
      const recovered = edits.removals.map(deletionEntry);
      this.doc.transact(() => this.activity.push(recovered), this.activity);
    }
    if (checkpoint) this.writeHistory(checkpoint, writerId, applied.currentBaseline());
  }

  private applyChanges(before: EditorRevision, after: EditorRevision): Replica {
    const { history, submission } = before;
    if (
      history &&
      (history.length !== this.history.size || history.some((key) => !this.history.has(key)))
    ) {
      // Disk writes and media staging can race a received update. Generate our
      // change against what this editor saw, so a new trim remains concurrent
      // and unobserved caption characters and placements survive.
      const base = this.observed(history);
      base.applyChanges({ ...before, history: undefined }, after);
      this.undoManager.stopCapturing();
      for (const update of base.pending) Y.applyUpdate(this.doc, update, this);
      return base;
    }
    const positions = new Map(before.beats.map((b, i) => [b.id, i]));
    const live = new Set(after.beats.map((b) => b.id));
    if (positions.size !== before.beats.length || live.size !== after.beats.length)
      throw new Error('Duplicate editor beat.');
    // A Yjs transaction batches updates but cannot roll back a thrown error.
    // Validate and prepare all changed fields before writing the first one.
    const changes: (() => void)[] = [];
    if (submission) changes.push(() => this.submissions.set(submission, true));
    let projectChanged = before.title !== after.title;
    if (projectChanged) changes.push(() => this.record('project-title', after.title));
    if (after.editor !== undefined && after.editor !== before.editor) {
      const delta = projectDelta(
        this.initialEditor || this.settings.length ? before.editor : undefined,
        after.editor,
      );
      // Adding a beat advances its label counter, not a separate project edit.
      projectChanged ||=
        !!delta.takes.length || Object.keys(delta.fields).some((k) => k !== 'lastClipNumber');
      if (delta.takes.length || Object.keys(delta.fields).length)
        changes.push(() => this.settings.push([delta]));
    }
    const writer = before.writerId ?? 'editor';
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
    const entries =
      this.historyPolicy === undefined
        ? []
        : editorActivity(
            before,
            after,
            kept,
            new Set(this.activity.toArray().map((e) => e.id)),
            (id) => this.sources.has(id),
            projectChanged,
          );
    // Edits followed by a deletion can reach us in a single save. Apply only
    // the last snapshot's changes against the observed baseline. Restore reads
    // this hidden source so that concurrent edits to other fields also survive.
    const deleted = new Map<string, EditorRevision['beats'][number]>();
    for (const entry of entries) if (entry.deleted) deleted.set(entry.deleted.id, entry.deleted);
    positions.forEach((index, id) => {
      if (live.has(id)) return;
      const snapshot = deleted.get(id);
      if (snapshot) this.planBeat(before.beats[index], snapshot, changes);
      changes.push(() => this.doc.getArray<string>('deleted:' + id).push([writer]));
    });
    if (changes.length || after.removals?.length)
      this.edit(
        () => changes.forEach((apply) => apply()),
        () => entries,
      );
    return this;
  }

  insertAfter(beat: BeatInput, after: string | null) {
    this.edit(
      () => this.insert(beat, after),
      () => [activityEntry('add', beat)],
    );
  }

  renameProject(title: string) {
    this.edit(
      () => this.record('project-title', title),
      () => [{ ...activityEntry('project'), title }],
    );
  }

  placeAfter(id: string, after: string | null) {
    if (!this.sources.has(id)) throw new Error('Unknown beat');
    this.edit(
      () => this.place(id, after),
      () => [activityEntry('move', this.beat(id))],
    );
  }

  rename(id: string, title: string) {
    this.edit(
      () => this.record('title:' + id, title),
      () => [activityEntry('rename', { id, title })],
    );
  }

  caption(id: string, text: string) {
    this.edit(
      () => this.doc.getText('caption:' + id).insert(0, text),
      () => [activityEntry('caption', this.beat(id))],
    );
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
    this.edit(
      () => {
        if (remove) caption.delete(offset, remove);
        if (insert) caption.insert(offset, insert);
      },
      () => [activityEntry('caption', this.beat(id))],
    );
  }

  get canUndo() {
    return this.undoManager.canUndo();
  }
  get canRedo() {
    return this.undoManager.canRedo();
  }

  remove(id: string) {
    this.edit(
      () => this.doc.getArray<boolean>('deleted:' + id).push([true]),
      () => {
        const beats = this.beats;
        const index = beats.findIndex((b) => b.id === id);
        return index < 0 ? [] : [deletionEntry(removalAt(beats, index))];
      },
    );
  }

  /** Explicit Restore reverses the observed deletions of this beat only. A concurrent
   * deletion still wins. Keep any edits made to its hidden source by another writer. */
  restoreBeat(
    input: BeatInput,
    previous?: string,
    next?: string,
    replay?: { writerId: string; undoHistory: string; receiptId: string },
  ) {
    if (this.historyPolicy === undefined) throw new Error('This Pulse does not share its history.');
    if (replay) checkWriter(replay.writerId);
    const checkpoint = replay && prepareHistory(replay.undoHistory);
    const { id } = input;
    checkAnchors(id, previous, next);
    const live = this.beats;
    if (live.some((b) => b.id === id)) throw new Error('This beat is already on the timeline.');
    const following = live.findIndex((b) => b.id === next);
    const anchor =
      previous && live.some((b) => b.id === previous)
        ? previous
        : following >= 0
          ? (live[following - 1]?.id ?? null)
          : (live.at(-1)?.id ?? null);
    const existing = this.sources.has(id);
    const beat = archivedBeat(existing ? this.beat(id) : input);
    this.edit(
      () => {
        if (!existing) return this.insert(beat, anchor);
        const removals = this.doc.getArray<string | boolean>('deleted:' + id);
        if (removals.length) removals.delete(0, removals.length);
        if (!this.inserted.has(id)) this.inserted.set(id, true);
        this.place(id, anchor);
      },
      () => [activityEntry('restore', beat, replay?.receiptId)],
    );
    // The document writer publishes the restoration and this cursor in one manifest.
    if (checkpoint && replay) this.writeHistory(checkpoint, replay.writerId);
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
    this.edit(
      () => cuts.set(op, { id: op, startMs, endMs, observed }),
      () => [activityEntry('trim', this.beat(id))],
    );
  }

  undo() {
    this.replay('undo');
  }

  redo() {
    this.replay('redo');
  }

  private replay(direction: 'undo' | 'redo') {
    const cut = this.historyPolicy === undefined ? undefined : this.currentCut();
    if (!this.undoManager[direction]() || !cut) return;
    const before = cut.beats;
    const after = this.beats;
    const prior = new Set(before.map((b) => b.id));
    const live = new Set(after.map((b) => b.id));
    const events = [activityEntry(direction)];
    if (this.initialEditor) {
      const change = timelineChange(cut, this.currentCut());
      if (change) events[0].change = change;
    }
    before.forEach((b, i) => {
      if (!live.has(b.id)) events.push(deletionEntry(removalAt(before, i)));
    });
    for (const beat of after) if (!prior.has(beat.id)) events.push(activityEntry('restore', beat));
    // Journal this action outside the Undo manager's tracked origins. Recording
    // the result must neither consume Redo nor make the history itself undoable.
    this.doc.transact(() => this.activity.push(events), this.activity);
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

  private currentPlacement({ beatId, token }: Placement) {
    return this.inserted.has(beatId) && this.current('placement:' + beatId) === token;
  }

  /** A legacy document retains the latest source of an explicitly deleted beat,
   * but not its deletion time. Return copies in placement order, never inferred
   * edits or undone additions. The owner must still verify the recordings. */
  earlierDeletions(): SharedRemoval[] {
    if (this.historyPolicy !== undefined) throw new Error('This Pulse already shares its history.');
    const result: SharedRemoval[] = [];
    let previous: string | undefined;
    const gap: string[] = [];
    const flush = (next?: string) => {
      for (const id of gap) {
        try {
          checkAnchors(id, previous, next);
          result.push({
            receiptId: digest(JSON.stringify(['legacy-delete', this.meta.get('id'), id])),
            deleted: archivedBeat(this.beat(id)),
            ...(previous && { previous }),
            ...(next && { next }),
          });
        } catch {
          // Legacy manifests only validated live beats. A damaged hidden
          // source must not enter the archive or block recovery of other beats.
        }
      }
      gap.length = 0;
      previous = next;
    };
    for (const placement of this.order.toArray()) {
      if (!this.currentPlacement(placement)) continue;
      const { beatId } = placement;
      if (this.doc.getArray('deleted:' + beatId).length) gap.push(beatId);
      else flush(beatId);
    }
    flush();
    return result;
  }

  get beats() {
    return this.order
      .toArray()
      .filter(
        (placement) =>
          this.currentPlacement(placement) &&
          this.doc.getArray<boolean>('deleted:' + placement.beatId).length === 0,
      )
      .map(({ beatId }) => this.beat(beatId));
  }

  get pending() {
    return [...this.outbox].map((key) => this.history.get(key)!);
  }

  receive(...updates: Uint8Array[]) {
    for (const bytes of updates) this.integrate(bytes);
  }

  private integrate(bytes: Uint8Array, expected?: string) {
    // A dependent update may produce no Yjs event until its predecessor arrives.
    const copy = new Uint8Array(bytes);
    const key = digest(copy);
    if (expected !== undefined && key !== expected) throw new Error('Missing or damaged update');
    this.history.set(key, copy);
    Y.applyUpdate(this.doc, copy);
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
    // A compacted seed still has to fit the welcome frame. Keep an existing
    // bounded set intact if the merged form would strand an offline peer.
    if (merged.length > maxSeedBytes) return;
    const pending = [...this.history].filter(([key]) => this.outbox.has(key));
    this.history.clear();
    this.history.set(digest(merged), merged);
    for (const [key, update] of pending) this.history.set(key, update);
  }

  private manifest(): Manifest {
    const history = [...this.history.keys()];
    const editor = projectSettings(this.initialEditor, this.settings.toArray());
    const policy = this.historyPolicy === undefined ? null : JSON.parse(this.historyPolicy);
    const priorHistory = Array.isArray(policy) ? this.readHistory(policy) : undefined;
    const previous = this.privateJournal();
    return {
      format: 'pulse-document',
      version: 1,
      id: this.meta.get('id')!,
      ...(this.meta.has('ownerId')
        ? { owner: { id: this.meta.get('ownerId')!, name: this.meta.get('ownerName')! } }
        : {}),
      ...(editor !== undefined && { editor }),
      ...(this.historyPolicy !== undefined && {
        activity: [...(previous ?? []), ...this.activity.toArray()],
      }),
      ...(previous === undefined && { privateHistoryPending: true }),
      ...(Array.isArray(policy)
        ? priorHistory
          ? { priorHistory }
          : { priorHistoryPending: true }
        : policy !== null && { archive: policy }),
      ...this.writerHistory(),
      title: this.current('project-title') ?? this.meta.get('title')!,
      revision: digest([...history].sort().join('')),
      beats: this.beats,
      history,
      pending: [...this.outbox],
    };
  }

  toYAML() {
    return stringify(this.manifest());
  }

  save(): Saved {
    return {
      yaml: this.toYAML(),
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
    return this.load(yaml, (key) => files.get(key)).replica;
  }

  // Resolve one validated name at a time. A working document can replay its
  // immutable records without copying the entire folder into another Map.
  static load(yaml: string | object, read: (key: string) => Uint8Array | undefined) {
    const m = parseManifest(yaml);
    const replica = new Replica();
    for (const key of m.history) {
      const bytes = read(key);
      if (!bytes) throw new Error('Missing or damaged update');
      replica.integrate(bytes, key);
    }
    for (const key of m.pending) {
      if (!replica.history.has(key)) throw new Error('Unknown pending update');
      replica.outbox.add(key);
    }
    if (!equalityDeep(m, replica.manifest())) throw new Error('Document and history disagree');
    return { replica, revision: m };
  }
}
