// The macOS companion uses the same document.ts and originals.ts against Node file handles.
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';

// Node resolves the service entry point to the absolute path inside the app bundle.
export const resources = dirname(process.argv[1]);
export const root =
  process.env.PULSE_FIXTURE_ROOT ||
  join(homedir(), 'Library', 'Application Support', 'Pulse Nearby');
process.umask(0o077);

// Access records have no compare-and-swap. Acquire the lock before opening
// projects, and pass the same open file description to every writer on fd 3.
// Never explicitly unlock it. Other writers may still be running after a crash.
function lockLibrary() {
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const { O_CREAT, O_RDWR, O_NOFOLLOW } = fs.constants;
    const fd = fs.openSync(join(root, '.writer.lock'), O_CREAT | O_RDWR | O_NOFOLLOW, 0o600);
    const { status } = spawnSync(join(resources, 'commit'), ['--lock-library'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
    });
    if (status === 0) return fd;
    fs.closeSync(fd);
  } catch {
    // Unavailable storage must also prevent startup.
  }
  return null;
}
export const libraryLock = lockLibrary();

// Device and project credentials stay outside the copyable project folders.
export function savePrivateFile(target, value) {
  const temp = target + '.' + randomUUID();
  fs.writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
  fs.renameSync(temp, target);
  const fd = fs.openSync(dirname(target), 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

class Entry {
  constructor(...parts) {
    this.path = join(
      ...parts.map((p) =>
        typeof p === 'string' ? (p.startsWith('file:') ? fileURLToPath(p) : p) : p.path,
      ),
    );
  }
  get uri() {
    return pathToFileURL(this.path).href;
  }
  get exists() {
    return fs.existsSync(this.path);
  }
  get name() {
    return basename(this.path);
  }
}
export class Directory extends Entry {
  create() {
    fs.mkdirSync(this.path, { recursive: true });
  }
}
export const FileMode = { ReadOnly: 'r', ReadWrite: 'r+' };
export const recordingChanged = new Error('The original recording changed. Choose the clip again.');

function checkRecording(stat, expected) {
  const { dev, ino, size, mtimeNs } = stat;
  const identity = [dev, ino, size, mtimeNs / 1000000000n, mtimeNs % 1000000000n].join(':');
  if (!stat.isFile() || identity !== expected) throw recordingChanged;
}

export class File extends Entry {
  constructor(...parts) {
    super(...parts);
    this.recordingIdentity = parts[0]?.recordingIdentity;
  }
  get size() {
    return this.exists ? fs.statSync(this.path).size : 0;
  }
  create({ intermediates, overwrite } = {}) {
    if (intermediates) fs.mkdirSync(dirname(this.path), { recursive: true });
    fs.writeFileSync(this.path, '', { flag: overwrite ? 'w' : 'wx' });
  }
  textSync() {
    return fs.readFileSync(this.path, 'utf8');
  }
  bytesSync() {
    return new Uint8Array(fs.readFileSync(this.path));
  }
  write(bytes) {
    fs.writeFileSync(this.path, bytes);
  }
  async copy(target) {
    if (this.recordingIdentity === undefined)
      return fs.promises.copyFile(this.path, target.path, fs.constants.COPYFILE_EXCL);

    // Keep the confirmed source open for the entire copy. Reopening the path
    // after validation could share a different movie under the original name.
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const source = await fs.promises.open(this.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      checkRecording(await source.stat({ bigint: true }), this.recordingIdentity);
      await pipeline(
        source.createReadStream({ autoClose: false }),
        fs.createWriteStream(target.path, { flags: 'wx' }),
      );
      checkRecording(await source.stat({ bigint: true }), this.recordingIdentity);
      checkRecording(await fs.promises.lstat(this.path, { bigint: true }), this.recordingIdentity);
    } finally {
      await source.close();
    }
  }
  copySync(target) {
    fs.copyFileSync(this.path, target.path, fs.constants.COPYFILE_EXCL);
  }
  moveSync(target) {
    fs.renameSync(this.path, target.path);
    this.path = target.path;
  }
  delete() {
    fs.unlinkSync(this.path);
  }
  open(mode) {
    const fd = fs.openSync(this.path, mode);
    return {
      offset: 0,
      close: () => fs.closeSync(fd),
      readBytes(n) {
        const data = Buffer.alloc(n);
        const count = fs.readSync(fd, data, 0, n, this.offset);
        return data.subarray(0, count);
      },
      writeBytes(bytes) {
        if (fs.writeSync(fd, bytes, 0, bytes.length, this.offset) !== bytes.length)
          throw new Error('Short write');
      },
    };
  }
}
export const Paths = {
  document: new Directory(root),
  get availableDiskSpace() {
    const stat = fs.statfsSync(root);
    return stat.bavail * stat.bsize;
  },
};
export async function hashFile(uri) {
  const sha = createHash('sha256');
  for await (const chunk of fs.createReadStream(fileURLToPath(uri))) sha.update(chunk);
  return sha.digest('hex');
}
export function hashPulseFileSync(uri) {
  const sha = createHash('sha256');
  const chunk = Buffer.alloc(128 * 1024);
  const fd = fs.openSync(fileURLToPath(uri), 'r');
  try {
    for (;;) {
      const count = fs.readSync(fd, chunk);
      if (!count) return sha.digest('hex');
      sha.update(chunk.subarray(0, count));
    }
  } finally {
    fs.closeSync(fd);
  }
}
export function commitPulseRevision(uri, before, next, files) {
  const fields = [fileURLToPath(uri), before ?? '', next, files.join('\n')];
  if (fields.some((s) => s.includes('\0')) || files.some((f) => /[\r\n]/.test(f)))
    throw new Error('Invalid file name');
  const proc = spawnSync(join(resources, 'commit'), [], {
    stdio: ['pipe', 'pipe', 'pipe', libraryLock],
    input: fields.join('\0') + '\0',
    encoding: 'utf8',
  });
  if (proc.status !== 0 || proc.stdout !== '0')
    throw new Error('Reopen the Pulse to verify its revision.');
}
