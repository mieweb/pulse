import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { uuidv4 } from 'lib0/random';

import { documentDir } from '@/utils/storage-root';
import { validAssetId } from './editor-metadata';
import { hashFile } from './nearby';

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

export async function verifyOriginal(projectId: string, assetId: string, uri?: string) {
  const file = uri ? new File(uri) : original(projectId, assetId);
  if (!file.exists || file.size <= 0 || (await hashFile(file.uri)) !== assetId.slice(0, 64))
    throw new Error('The original recording is missing or damaged.');
}

// Hash the staged copy, never the whole library. One immutable original can serve several beats.
export async function stageOriginal(projectId: string, uri: string) {
  const source = new File(uri);
  if (!source.exists || !source.size) throw new Error('The original recording is missing.');
  const suffix = source.name.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() ?? 'bin';
  const media = new Directory(projectFolder(projectId), 'media');
  media.create({ intermediates: true, idempotent: true });
  const part = new File(media, uuidv4() + '.part');
  const temporaryUri = part.uri;
  try {
    await source.copy(part);
    if (part.size !== source.size) throw new Error('The recording could not be copied in full.');
    const id = (await hashFile(part.uri)) + '.' + suffix;
    const target = original(projectId, id);
    if (target.exists) await verifyOriginal(projectId, id);
    else part.moveSync(target);
    return id;
  } finally {
    // moveSync retargets this File. The actual recording may also have a .part suffix.
    if (part.uri === temporaryUri && part.exists) part.delete();
  }
}

export const originals = {
  has(project: string, id: string) {
    return original(project, id).exists;
  },
  uri: originalUri,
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
    const received = part.size || 0;
    if (
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      bytes.length !== Math.min(chunkSize, total - offset) ||
      !bytes.length
    )
      throw new Error('Incomplete recording transfer.');
    if (target.exists) {
      await verifyOriginal(project, id);
      return true;
    }
    if (offset && received !== offset) throw new Error('Incomplete recording transfer.');
    // A new connection requests byte zero to learn the total. Asking for the saved
    // offset first would ask for EOF after a crash between the last write and rename.
    if (!offset && received >= total) {
      if ((await hashFile(part.uri)) === id.slice(0, 64)) {
        part.moveSync(target);
        return true;
      }
      // A complete but invalid (or oversized) partial cannot be repaired by appending.
      part.delete();
    }
    const retained = part.size || 0;
    if (total - retained > Paths.availableDiskSpace)
      throw new Error('Free up space to receive this recording.');
    // Keep an interrupted prefix, including a short write in the middle of a chunk.
    // Room requests the next bytes from offset() and the final hash covers the prefix.
    if (!offset && retained >= bytes.length) return false;
    if (!offset) part.create({ intermediates: true, overwrite: true });
    const handle = part.open(FileMode.ReadWrite);
    try {
      handle.offset = offset;
      handle.writeBytes(bytes);
    } finally {
      handle.close();
    }
    if (part.size !== offset + bytes.length) throw new Error('Recording write failed.');
    if (part.size !== total) return false;
    if ((await hashFile(part.uri)) !== id.slice(0, 64)) {
      part.delete();
      throw new Error('Recording verification failed. Reconnect to retry.');
    }
    part.moveSync(target);
    return true;
  },
};
