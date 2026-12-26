// The macOS companion uses the same document.ts and originals.ts against Node file handles.
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// Node resolves the service entry point to the absolute path inside the app bundle.
export const resources = dirname(process.argv[1]);
export const root =
  process.env.PULSE_FIXTURE_ROOT ||
  join(homedir(), 'Library', 'Application Support', 'Pulse Nearby');
process.umask(0o077);
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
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
export class File extends Entry {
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
    await fs.promises.copyFile(this.path, target.path, fs.constants.COPYFILE_EXCL);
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
// The companion has a transport and uses the streaming async path for transfers.
export const nearby = { available: true };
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
    input: fields.join('\0') + '\0',
    encoding: 'utf8',
  });
  if (proc.status !== 0 || proc.stdout !== '0')
    throw new Error('Reopen the Pulse to verify its revision.');
}
