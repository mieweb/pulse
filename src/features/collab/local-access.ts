import * as SecureStore from 'expo-secure-store';
import { Directory, File } from 'expo-file-system';
import { Buffer } from 'buffer';
import { documentDir } from '@/utils/storage-root';

import { accessSchema, randomId, type Access } from './access';
import { PulseDocument } from './document';
import { parseManifest } from './replica';
import { originals, projectFolder } from './originals';
import type { RoomStore } from './room';

const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  keychainService: 'com.mieweb.pulse.nearby',
};
const get = (key: string) => SecureStore.getItem(key, options);
const put = (key: string, value: string) => SecureStore.setItem(key, value, options);

export function ownerId() {
  const existing = get('identity');
  if (existing) return existing;
  const id = randomId();
  put('identity', id);
  return id;
}

// Membership is device-private. An archive or a copied Pulse directory carries no grant.
// Keep individual Keychain items small. Publish the generation pointer only after all pieces.
function generation(project: string) {
  const head = get('current.' + project);
  if (!head) return null;
  const [prefix, size] = head.split('.');
  if (!/^[a-f0-9]{32}$/.test(prefix) || !/^\d{1,5}$/.test(size))
    throw new Error('Invalid access record.');
  return Array.from({ length: Number(size) }, (_, i) => prefix + '.' + i);
}
function save(access: Access) {
  const previous = generation(access.id);
  const id = randomId();
  const encoded = Buffer.from(JSON.stringify(access)).toString('base64');
  const parts = encoded.match(/.{1,1500}/g)!;
  parts.forEach((part, i) => put(id + '.' + i, part));
  put('current.' + access.id, id + '.' + parts.length);
  for (const key of previous ?? []) void SecureStore.deleteItemAsync(key, options).catch(() => {});
}
function read(project: string) {
  const keys = generation(project);
  if (!keys) return null;
  try {
    const value = Buffer.from(keys.map(get).join(''), 'base64').toString();
    const access = accessSchema.parse(JSON.parse(value));
    if (access.id !== project) throw new Error();
    return access;
  } catch {
    throw new Error('Couldn’t read the saved permission on this device.');
  }
}

export const localStore: RoomStore = {
  list() {
    const dir = new Directory(documentDir(), 'drafts');
    if (!dir.exists) return [];
    return dir
      .list()
      .filter(
        (d) =>
          d instanceof Directory &&
          /^[a-f0-9]{32}$/.test(d.name) &&
          new File(d, 'pulse.yaml').exists,
      )
      .map((d) => d.name);
  },
  save,
  access: read,
  // Read only the manifest for the picker. Opening replays and verifies all edit records.
  summary: (id) => parseManifest(new File(projectFolder(id), 'pulse.yaml').textSync()),
  open: (id) => PulseDocument.open(projectFolder(id)),
  join(id, seed, validate) {
    const folder = projectFolder(id);
    if (folder.exists) throw new Error('A project with this identity is already saved here.');
    return PulseDocument.join(folder, seed, validate);
  },
  media: originals,
};
