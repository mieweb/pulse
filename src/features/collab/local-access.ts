import { Directory, File } from 'expo-file-system';
import { documentDir } from '@/utils/storage-root';

import { accessSchema } from './access';
import { PulseDocument } from './document';
import { originals, projectFolder } from './originals';
import { readPrivateRecord, savePrivateRecord } from './private-record';
import type { RoomStore } from './room';

export { ownerId } from './private-record';

function read(project: string) {
  try {
    const value = readPrivateRecord(project);
    if (value === null) return null;
    const access = accessSchema.parse(value);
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
          (new File(d, 'pulse.yaml').exists || new File(d, 'pulse.yaml.previous').exists),
      )
      .map((d) => d.name);
  },
  save: (access) => savePrivateRecord(access.id, access),
  access: read,
  open: (id) => PulseDocument.open(projectFolder(id)),
  join: (id, seed, validate) => PulseDocument.join(projectFolder(id), seed, validate),
  media: originals,
};
