import { AppState } from 'react-native';
import {
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker';

import { displayName, randomId } from './access';
import { copyToDraft, shareDraft } from './draft-bridge';
import { localStore, ownerId } from './local-access';
import { nearby } from './nearby';
import { stageOriginal } from './originals';
import { Room } from './room';
export type { SharingState } from './room';

const room = new Room(nearby, localStore);
let listening = false;
export const sharing = {
  available: room.available,
  subscribe: room.subscribe,
  getSnapshot: room.getSnapshot,
  start: async () => {
    if (!listening && room.available) {
      listening = true;
      AppState.addEventListener('change', (state) => room.setActive(state === 'active'));
    }
    await room.start();
  },
  open: room.open,
  join: room.join,
  invite: room.invite,
  cancelJoin: () => room.cancelJoin(),
  leave: room.leave,
  setHosting: room.setHosting,
  revoke: room.revoke,
  edit: room.edit,
  mediaUri: room.mediaUri,
  async create(draftId: string, ownerName: string) {
    const owner = { id: ownerId(), name: displayName(ownerName) };
    const doc = await shareDraft(draftId, randomId(), owner);
    room.useNew(doc);
  },
  async addVideo() {
    const project = room.getSnapshot().current;
    if (!project || project.left) throw new Error('Open a shared project first.');
    const result = await launchImageLibraryAsync({
      mediaTypes: ['videos'],
      preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current,
    });
    if (result.canceled) return;
    const clip = result.assets[0];
    if (!clip.duration || clip.duration < 1)
      throw new Error('Choose a video with a readable duration.');
    const assetId = await stageOriginal(project.id, clip.uri);
    const current = room.getSnapshot().current;
    if (current?.id !== project.id)
      throw new Error('The open project changed. Add the video again.');
    const beats = current.revision.beats;
    room.edit(
      [
        'insertAfter',
        {
          id: randomId(),
          title: 'Beat ' + (beats.length + 1),
          assetId,
          sourceDurationMs: clip.duration,
        },
        beats.at(-1)?.id ?? null,
      ],
      ['media/' + assetId],
    );
  },
  async copyToDraft() {
    const project = room.getSnapshot().current;
    if (!project) throw new Error('Open a shared project first.');
    return copyToDraft(project.revision);
  },
};
