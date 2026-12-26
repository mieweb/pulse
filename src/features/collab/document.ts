import { Directory, File } from 'expo-file-system';
import { equalityDeep } from 'lib0/function';
import { uuidv4 } from 'lib0/random';
import { parse } from 'yaml';

import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { checkRecordSize } from './protocol';
import {
  digest,
  maxSeedBytes,
  parseManifest,
  Replica,
  undoBaseline,
  type BeatInput,
  type EditorRevision,
  type Manifest,
  type Owner,
} from './replica';
import { convertPersonal, createPersonal, editPersonal, readPersonal } from './personal-document';

const manifest = 'pulse.yaml';

/** Write new bytes only. Even after an interrupted commit the prior manifest is self-contained. */
function stage(directory: Directory, replica: Replica, keys: string[]) {
  const history = new Directory(directory, 'history');
  history.create({ intermediates: true, idempotent: true });
  const staged: string[] = [];
  for (const key of keys) {
    const file = new File(history, key);
    if (file.exists) {
      if (digest(file.bytesSync()) !== key) throw new Error('Damaged Pulse update');
    } else {
      // A short write cannot poison this digest's final pathname.
      const part = new File(history, uuidv4() + '.part');
      part.write(replica.update(key));
      if (digest(part.bytesSync()) !== key) throw new Error('Incomplete Pulse update');
      part.moveSync(file);
    }
    staged.push('history/' + key);
  }
  return staged;
}

type Edit = Pick<
  Replica,
  | 'applyEditor'
  | 'insertAfter'
  | 'renameProject'
  | 'placeAfter'
  | 'rename'
  | 'caption'
  | 'setCaption'
  | 'remove'
  | 'enableHistory'
  | 'saveHistory'
  | 'restoreBeat'
  | 'trim'
  | 'undo'
  | 'redo'
  | 'receive'
  | 'acknowledge'
  | 'compact'
>;

export type Command = { [K in keyof Edit]: [K, ...Parameters<Edit[K]>] }[keyof Edit];

/** A failed write ends this editing session. Reopen from disk before exposing or sending changes. */
export class PulseDocument {
  private closed = false;
  private constructor(
    private readonly directory: Directory,
    private readonly replica: Replica | undefined,
    private yaml: string,
    private revisionJSON: string,
    readonly recovered: boolean,
  ) {}

  static createPersonal(
    directory: Directory,
    initial: EditorRevision,
    prior?: string,
    media: string[] = [],
    beforePublish?: (yaml: string) => void,
  ) {
    const { yaml, revision } = createPersonal(initial, prior);
    directory.create({ intermediates: true, idempotent: true });
    beforePublish?.(yaml);
    commitPulseRevision(directory.uri, null, yaml, media);
    return new PulseDocument(directory, undefined, yaml, JSON.stringify(revision), false);
  }

  static create(
    directory: Directory,
    initial: Parameters<typeof Replica.create>[0],
    media: string[] = [],
  ) {
    return this.initialize(directory, Replica.create(initial), media);
  }

  static join(directory: Directory, initial: Uint8Array, validate: (revision: Manifest) => void) {
    // Room has already checked that this device has no saved membership. A
    // failed permission write can leave the verified welcome seed on disk.
    // Resume only that exact seed, never a local edit or recovery revision.
    if (
      new File(directory, manifest).exists ||
      new File(directory, manifest + '.previous').exists
    ) {
      const doc = this.open(directory);
      const revision = doc.revision;
      if (
        doc.recovered ||
        revision.history.length !== 1 ||
        revision.history[0] !== digest(initial) ||
        revision.pending.length
      )
        throw new Error('A different Pulse is already saved here.');
      validate(revision);
      return doc;
    }
    // A failed first publication can leave the immutable seed but no manifest.
    // Only resume matching staging. initialize validates the invitation, rechecks
    // the staged digest and asks the writer to create under its normal lock.
    if (directory.exists && !new File(directory, 'history', digest(initial)).exists)
      throw new Error('A different Pulse is already saved here.');
    return this.initialize(directory, Replica.fromUpdate(initial), [], validate);
  }

  private static initialize(
    directory: Directory,
    replica: Replica,
    media: string[],
    validate?: (revision: Manifest) => void,
    expected: string | null = null,
  ) {
    const yaml = replica.toYAML();
    const { revision } = Replica.load(yaml, (key) => replica.update(key));
    const doc = new PulseDocument(directory, replica, yaml, JSON.stringify(revision), false);
    if (validate) validate(doc.revision);
    const staged = stage(directory, replica, revision.history);
    commitPulseRevision(directory.uri, expected, yaml, [...staged, ...media]);
    return doc;
  }

  static open(directory: Directory) {
    const load = (file: File, recovered: boolean) => {
      const yaml = file.textSync();
      const data = parse(yaml, { maxAliasCount: 0 });
      if (!data || typeof data !== 'object') throw new Error('Invalid Pulse document.');
      if (data.version === 2)
        return new PulseDocument(
          directory,
          undefined,
          yaml,
          JSON.stringify(readPersonal(data)),
          recovered,
        );
      const { replica, revision } = Replica.load(data, (key) =>
        new File(directory, 'history', key).bytesSync(),
      );
      return new PulseDocument(directory, replica, yaml, JSON.stringify(revision), recovered);
    };
    try {
      return load(new File(directory, manifest), false);
    } catch (error) {
      const previous = new File(directory, manifest + '.previous');
      if (!previous.exists) throw error;
      return load(previous, true);
    }
  }

  /** Upgrade early offline replicas in place. The writer retains the verified
   * v1 manifest and all its original updates for recovery. Never demote a room. */
  asPersonal() {
    if (!this.replica) return this;
    if (this.recovered || this.revision.owner)
      throw new Error('Expected an editable private Pulse.');
    const { yaml } = convertPersonal(this.revision, this.replica.personalActivity());
    this.closed = true;
    commitPulseRevision(this.directory.uri, this.yaml, yaml, []);
    const saved = PulseDocument.open(this.directory);
    if (saved.recovered || saved.replica) throw new Error('Unable to verify private Pulse.');
    return saved;
  }

  collaborate(owner: Owner) {
    if (this.recovered || this.replica) throw new Error('Expected a private Pulse.');
    const before = this.revision;
    const replica = Replica.collaborate(before, owner);
    const doc = PulseDocument.initialize(
      this.directory,
      replica,
      [],
      (next) => {
        const [seed, ...updates] = next.history;
        if (replica.update(seed).length > maxSeedBytes)
          throw new Error('This Pulse is too large to invite.');
        for (const key of updates) checkRecordSize(replica.update(key).length, false);
        // Verify the cut and both kinds of history after serializing and replaying
        // the new replica, while the last published file is still the private YAML.
        if (
          next.id !== before.id ||
          undoBaseline(next) !== undoBaseline(before) ||
          next.privateHistoryPending ||
          next.priorHistoryPending ||
          !equalityDeep(next.activity, before.activity) ||
          !equalityDeep(next.priorHistory, before.priorHistory) ||
          !equalityDeep(next.undoByWriter, before.undoByWriter) ||
          !equalityDeep(next.undoAt, before.undoAt)
        )
          throw new Error('Incomplete Pulse history.');
      },
      this.yaml,
    );
    this.closed = true;
    return doc;
  }

  get personalOrigin() {
    const raw = this.replica?.personalOrigin;
    return raw && JSON.parse(raw).revision;
  }

  /** Reuse one active editor replica only while the exact published manifest is current.
   * Commit still verifies the immutable updates and performs the native locked comparison. */
  isCurrent(directory: Directory) {
    return (
      !this.closed &&
      !this.recovered &&
      this.directory.uri === directory.uri &&
      new File(directory, manifest).textSync() === this.yaml
    );
  }

  get revision() {
    if (this.closed) throw new Error('Reopen this Pulse before continuing');
    // Only the already verified revision is cached. Give each caller an
    // independent snapshot without reparsing all YAML and embedded history.
    return JSON.parse(this.revisionJSON) as Manifest;
  }

  atHistory(history: readonly string[]): Manifest {
    if (this.closed || !this.replica) throw new Error('Reopen this Pulse before continuing');
    return this.replica.atHistory(history);
  }

  planRestore(input: BeatInput, previous?: string, next?: string) {
    if (this.closed || this.recovered || !this.replica)
      throw new Error('Reopen this Pulse before continuing');
    return this.replica.planRestore(input, previous, next);
  }

  earlierDeletions() {
    if (this.closed || this.recovered || !this.replica)
      throw new Error('Reopen this Pulse before continuing');
    return this.replica.earlierDeletions();
  }

  get canUndo() {
    return !this.closed && !this.recovered && !!this.replica?.canUndo;
  }
  get canRedo() {
    return !this.closed && !this.recovered && !!this.replica?.canRedo;
  }

  update(key: string) {
    if (this.closed || this.recovered || !this.replica)
      throw new Error('Reopen this Pulse before sending');
    return this.replica.update(key);
  }

  get pending() {
    const { pending } = this.revision;
    if (this.recovered || !this.replica) return [];
    return this.replica.pending.map((bytes, i) => ({ id: pending[i], bytes: bytes.slice() }));
  }

  commit(
    command: Command,
    media: string[] = [],
    validate?: (revision: Manifest) => void,
    validateLocalUpdate?: (byteLength: number) => void,
  ) {
    if (this.recovered) throw new Error('Recovered Pulse is read-only');
    if (!this.replica) {
      const { revision, yaml } = editPersonal(this.revision, command);
      this.closed = true;
      commitPulseRevision(this.directory.uri, this.yaml, yaml, media);
      this.yaml = yaml;
      this.revisionJSON = JSON.stringify(revision);
      this.closed = false;
      return;
    }
    const [method, ...args] = command;
    const { history, id, owner, pending, priorHistory, privateHistoryPending } = this.revision;
    const initialEditor = this.replica.initialEditor;
    const historyPolicy = this.replica.historyPolicy;
    const origin = this.replica.personalOrigin;
    this.closed = true;
    // Never hand out the mutable replica. A callback could retain it or mutate after an await.
    Reflect.apply(this.replica[method], this.replica, args);
    // Local edits append to the outbox. Check their actual Yjs bytes before
    // staging anything, including when no peers are currently connected.
    if (validateLocalUpdate) {
      for (const update of this.replica.pending.slice(pending.length))
        validateLocalUpdate(update.byteLength);
    }
    const yaml = this.replica.toYAML();
    const next = parseManifest(yaml);
    if (
      next.id !== id ||
      this.replica.personalOrigin !== origin ||
      (!privateHistoryPending && next.privateHistoryPending) ||
      next.owner?.id !== owner?.id ||
      next.owner?.name !== owner?.name ||
      this.replica.initialEditor !== initialEditor ||
      (priorHistory && !next.priorHistory) ||
      (this.replica.historyPolicy !== historyPolicy &&
        (historyPolicy !== undefined || (method !== 'enableHistory' && method !== 'receive')))
    )
      throw new Error('Pulse identity changed');
    const revisionJSON = JSON.stringify(next);
    if (validate) validate(JSON.parse(revisionJSON));
    // Do not rotate an externally damaged current revision over the recovery copy.
    for (const key of history) {
      const bytes = new File(this.directory, 'history', key).bytesSync();
      if (digest(bytes) !== key) throw new Error('Damaged Pulse update');
    }
    const known = new Set(history);
    const staged = stage(
      this.directory,
      this.replica,
      next.history.filter((key) => !known.has(key)),
    );
    commitPulseRevision(this.directory.uri, this.yaml, yaml, [...staged, ...media]);
    this.yaml = yaml;
    this.revisionJSON = revisionJSON;
    this.closed = false;
  }
}
