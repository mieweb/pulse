import { Directory, File } from 'expo-file-system';
import { uuidv4 } from 'lib0/random';

import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { digest, parseManifest, Replica, type Manifest, type Saved } from './replica';

const manifest = 'pulse.yaml';

function read(directory: Directory, yaml: string): Replica {
  const { history } = parseManifest(yaml);
  const files = new Map(
    history.map((key) => [key, new File(directory, 'history', key).bytesSync()]),
  );
  return Replica.open({ yaml, files });
}

/** Write new bytes only. Even after an interrupted commit the prior manifest is self-contained. */
function stage(directory: Directory, saved: Saved, known: ReadonlySet<string>) {
  const history = new Directory(directory, 'history');
  history.create({ intermediates: true, idempotent: true });
  const staged: string[] = [];
  for (const [key, bytes] of saved.files) {
    if (known.has(key)) continue;
    const file = new File(history, key);
    if (file.exists) {
      if (digest(file.bytesSync()) !== key) throw new Error('Damaged Pulse update');
    } else {
      // A short write cannot poison this digest's final pathname.
      const part = new File(history, uuidv4() + '.part');
      part.write(bytes);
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
    private readonly replica: Replica,
    private yaml: string,
    readonly recovered: boolean,
  ) {}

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
  ) {
    const saved = replica.save();
    const manifest = parseManifest(saved.yaml);
    validate?.(manifest);
    Replica.open(saved);
    const staged = stage(directory, saved, new Set());
    commitPulseRevision(directory.uri, null, saved.yaml, [...staged, ...media]);
    return new PulseDocument(directory, replica, saved.yaml, false);
  }

  static open(directory: Directory) {
    const load = (file: File, recovered: boolean) => {
      const yaml = file.textSync();
      return new PulseDocument(directory, read(directory, yaml), yaml, recovered);
    };
    try {
      return load(new File(directory, manifest), false);
    } catch (error) {
      const previous = new File(directory, manifest + '.previous');
      if (!previous.exists) throw error;
      return load(previous, true);
    }
  }

  get revision() {
    if (this.closed) throw new Error('Reopen this Pulse before continuing');
    return parseManifest(this.yaml);
  }

  atHistory(history: readonly string[]): Manifest {
    if (this.closed) throw new Error('Reopen this Pulse before continuing');
    return this.replica.atHistory(history);
  }

  get canUndo() {
    return !this.closed && !this.recovered && this.replica.canUndo;
  }
  get canRedo() {
    return !this.closed && !this.recovered && this.replica.canRedo;
  }

  update(key: string) {
    if (this.closed || this.recovered) throw new Error('Reopen this Pulse before sending');
    return this.replica.update(key);
  }

  get pending() {
    const { pending } = this.revision;
    if (this.recovered) return [];
    return this.replica.pending.map((bytes, i) => ({ id: pending[i], bytes: bytes.slice() }));
  }

  commit(
    [method, ...args]: Command,
    media: string[] = [],
    validate?: (revision: Manifest) => void,
    validateLocalUpdate?: (byteLength: number) => void,
  ) {
    if (this.recovered) throw new Error('Recovered Pulse is read-only');
    const { history, id, owner, pending } = this.revision;
    const initialEditor = this.replica.initialEditor;
    this.closed = true;
    // Never hand out the mutable replica. A callback could retain it or mutate after an await.
    Reflect.apply(this.replica[method], this.replica, args);
    // Local edits append to the outbox. Check their actual Yjs bytes before
    // staging anything, including when no peers are currently connected.
    if (validateLocalUpdate) {
      for (const update of this.replica.pending.slice(pending.length))
        validateLocalUpdate(update.byteLength);
    }
    const saved = this.replica.save();
    const next = parseManifest(saved.yaml);
    if (
      next.id !== id ||
      next.owner?.id !== owner?.id ||
      next.owner?.name !== owner?.name ||
      this.replica.initialEditor !== initialEditor
    )
      throw new Error('Pulse identity changed');
    validate?.(next);
    // Do not rotate an externally damaged current revision over the recovery copy.
    for (const key of history) {
      if (digest(new File(this.directory, 'history', key).bytesSync()) !== key)
        throw new Error('Damaged Pulse update');
    }
    const staged = stage(this.directory, saved, new Set(history));
    commitPulseRevision(this.directory.uri, this.yaml, saved.yaml, [...staged, ...media]);
    this.yaml = saved.yaml;
    this.closed = false;
  }
}
