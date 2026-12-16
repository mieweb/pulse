import { Directory, File } from 'expo-file-system';
import { uuidv4 } from 'lib0/random';

import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { digest, parseManifest, Replica, type Saved } from './replica';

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
  | 'insertAfter'
  | 'renameProject'
  | 'placeAfter'
  | 'rename'
  | 'caption'
  | 'remove'
  | 'trim'
  | 'undo'
  | 'redo'
  | 'receive'
  | 'acknowledge'
  | 'compact'
>;

type Command = { [K in keyof Edit]: [K, ...Parameters<Edit[K]>] }[keyof Edit];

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
    const replica = Replica.create(initial);
    const saved = replica.save();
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

  get pending() {
    const { pending } = this.revision;
    if (this.recovered) return [];
    return this.replica.pending.map((bytes, i) => ({ id: pending[i], bytes: bytes.slice() }));
  }

  commit([method, ...args]: Command, media: string[] = []) {
    if (this.recovered) throw new Error('Recovered Pulse is read-only');
    const { history, id } = this.revision;
    this.closed = true;
    // Never hand out the mutable replica. A callback could retain it or mutate after an await.
    Reflect.apply(this.replica[method], this.replica, args);
    const saved = this.replica.save();
    if (parseManifest(saved.yaml).id !== id) throw new Error('Pulse identity changed');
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
