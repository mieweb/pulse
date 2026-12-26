import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { uuidv4 } from 'lib0/random';

import { hashPulseFileSync } from '@/core/commit-pulse-revision';
import { documentDir } from '@/utils/storage-root';
import { validAssetId } from './editor-metadata';
import { hashFile as hashNearbyFile, nearby } from './nearby';

export { validAssetId };
export const chunkSize = 128 * 1024;
export function projectFolder(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid Pulse ID');
  return new Directory(documentDir(), 'drafts', id);
}

function original(projectId: string, assetId: string) {
  if (!validAssetId(assetId)) throw new Error('Invalid media ID');
  return new File(projectFolder(projectId), 'media', assetId);
}

export const originalUri = (projectId: string, assetId: string) => original(projectId, assetId).uri;

// Keep the off-thread hasher for Nearby transfers. Local document saves also
// run on builds without that transport.
const hashFile = (uri: string) =>
  nearby?.available === false ? hashPulseFileSync(uri) : hashNearbyFile(uri);

function recording(projectId: string, assetId: string, uri?: string) {
  if (!validAssetId(assetId)) throw new Error('Invalid media ID');
  const file = uri ? new File(uri) : original(projectId, assetId);
  if (!file.exists || file.size <= 0)
    throw new Error('The original recording is missing or damaged.');
  return file;
}

function checkHash(assetId: string, hash: string) {
  if (hash !== assetId.slice(0, 64))
    throw new Error('The original recording is missing or damaged.');
}

export async function verifyOriginal(projectId: string, assetId: string, uri?: string) {
  checkHash(assetId, await hashFile(recording(projectId, assetId, uri).uri));
}

export function verifyOriginalSync(projectId: string, assetId: string, uri?: string): void {
  checkHash(assetId, hashPulseFileSync(recording(projectId, assetId, uri).uri));
}

// Hash the staged copy, never the whole library. One immutable original can serve several beats.
function prepareOriginal(projectId: string, uri: string) {
  const source = new File(uri);
  const size = source.size;
  if (!source.exists || !size) throw new Error('The original recording is missing.');
  const suffix = source.name.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() ?? 'bin';
  const media = new Directory(projectFolder(projectId), 'media');
  media.create({ intermediates: true, idempotent: true });
  const part = new File(media, uuidv4() + '.part');
  const temporaryUri = part.uri;
  return {
    source,
    part,
    verifyCopy() {
      if (part.size !== size || source.size !== size)
        throw new Error('The recording could not be copied in full.');
    },
    publish(hash: string) {
      const id = hash + '.' + suffix;
      const target = original(projectId, id);
      if (target.exists) return { id, reused: true };
      part.moveSync(target);
      return { id, reused: false };
    },
    cleanup() {
      // moveSync retargets this File. A recording can itself have a .part suffix.
      if (part.uri === temporaryUri && part.exists) part.delete();
    },
  };
}

export async function stageOriginal(projectId: string, uri: string) {
  const copy = prepareOriginal(projectId, uri);
  try {
    await copy.source.copy(copy.part);
    copy.verifyCopy();
    const { id, reused } = copy.publish(await hashFile(copy.part.uri));
    if (reused) await verifyOriginal(projectId, id);
    return id;
  } finally {
    copy.cleanup();
  }
}

/** Stage a new immutable source without yielding a synchronous document transaction.
 * The caller includes media/<returned ID> in the revision's staged file list. */
export function stageOriginalSync(projectId: string, uri: string): string {
  const copy = prepareOriginal(projectId, uri);
  try {
    copy.source.copySync(copy.part);
    copy.verifyCopy();
    const { id, reused } = copy.publish(hashPulseFileSync(copy.part.uri));
    if (reused) verifyOriginalSync(projectId, id);
    return id;
  } finally {
    copy.cleanup();
  }
}

// Both transports share the same partial file. A reconnect can switch versions,
// resume a short write, or finish a verification interrupted after the last byte.
async function prepare(project: string, id: string, total: number, current = () => true) {
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error('Invalid recording size.');
  const target = original(project, id);
  if (target.exists) {
    await verifyOriginal(project, id);
    return null;
  }
  const part = new File(target.uri + '.part');
  if (part.size >= total) {
    if (await promote(project, id, current)) return null;
    if (!current()) return null;
  }
  const offset = part.size || 0;
  if (total - offset > Paths.availableDiskSpace)
    throw new Error('Free up space to receive this recording.');
  if (!part.exists) part.create({ intermediates: true });
  return { uri: part.uri, offset };
}

async function promote(project: string, id: string, current: () => boolean) {
  const target = original(project, id);
  const part = new File(target.uri + '.part');
  const hash = await hashFile(part.uri);
  // Hashing is asynchronous. The room may have closed or revoked this peer.
  if (!current()) return false;
  if (target.exists) {
    await verifyOriginal(project, id);
    return true;
  }
  if (hash !== id.slice(0, 64)) {
    part.delete();
    return false;
  }
  part.moveSync(target);
  return true;
}

async function finish(project: string, id: string, total: number, current = () => true) {
  if (new File(original(project, id).uri + '.part').size !== total)
    throw new Error('Incomplete recording transfer.');
  if (!(await promote(project, id, current)) && current())
    throw new Error('Recording verification failed. Reconnect to retry.');
}

export const originals = {
  has(project: string, id: string) {
    return original(project, id).exists;
  },
  uri: originalUri,
  prepare,
  finish,
  size(project: string, id: string) {
    return original(project, id).size || 0;
  },
  offset(project: string, id: string) {
    return new File(original(project, id).uri + '.part').size || 0;
  },
  read(project: string, id: string, offset: number) {
    const file = original(project, id);
    if (!Number.isSafeInteger(offset) || offset < 0 || !file.exists || file.size <= offset)
      return null;
    const handle = file.open(FileMode.ReadOnly);
    try {
      handle.offset = offset;
      return { bytes: handle.readBytes(Math.min(file.size - offset, chunkSize)), total: file.size };
    } finally {
      handle.close();
    }
  },
  async write(project: string, id: string, offset: number, total: number, bytes: Uint8Array) {
    const target = original(project, id);
    const part = new File(target.uri + '.part');
    if (
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      bytes.length !== Math.min(chunkSize, total - offset) ||
      !bytes.length
    )
      throw new Error('Incomplete recording transfer.');
    if (!offset) {
      // Legacy peers send the first chunk to tell us the length.
      const ready = await prepare(project, id, total);
      if (!ready) return true;
      if (ready.offset >= bytes.length) return false;
    } else {
      if (target.exists) {
        await verifyOriginal(project, id);
        return true;
      }
      if (part.size !== offset) throw new Error('Incomplete recording transfer.');
    }
    const handle = part.open(FileMode.ReadWrite);
    try {
      handle.offset = offset;
      handle.writeBytes(bytes);
    } finally {
      handle.close();
    }
    if (part.size !== offset + bytes.length) throw new Error('Recording write failed.');
    if (part.size !== total) return false;
    await finish(project, id, total);
    return true;
  },
};
