import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { createDraft, draftTakesClips, segmentExists } from '@/db/drafts';
import { hasLocalReceipt } from '@/db/local-settings';
import { linkedCapture } from '@/features/collab/linked-capture';
import { addExternalClip } from '@/features/recorder/add-external-clip';
import { deleteQuietly } from '@/utils/file-store';

import {
  type PairedDesktop,
  type LinkedSession,
  RemoteController,
  type RemotePorts,
} from './controller';

import {
  startPhoneNarration,
  stopPhoneNarration,
  markPhoneVideoStarted,
  narratedDesktopClip,
  prepareDesktopAudio,
  clearPhoneNarration,
} from './narration';

const key = 'pulse.desktop.remote.v1';
// Only the unfinished take and its original link go to disk. The Mac issues
// fresh credentials to the connected device each time the remote opens.
const pendingKey = 'pulse.desktop.linked.pending.v1';
async function saveRecord(storageKey: string, value: PairedDesktop | null) {
  if (value)
    await SecureStore.setItemAsync(storageKey, JSON.stringify(value), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  else await SecureStore.deleteItemAsync(storageKey);
}
// Only one take can be pending. The next successful import replaces this device-local id.
const localReceiptKey = 'desktopRemote.lastImportedTake';
const client = requireOptionalNativeModule<{
  scanInvitation(): Promise<string | null>;
  discover(pin: string): Promise<{ host: string; port: number } | null>;
  request(
    host: string,
    port: number,
    pin: string,
    action: string,
    credential: string,
    take: string | null,
    phoneMic: boolean,
  ): Promise<string>;
}>('PulseDesktopRemote');
export const supportsDesktop = client != null;

export async function scanInvitation() {
  if (!client?.scanInvitation) throw new Error('Update Pulse to scan a Mac code in the app.');
  return client.scanInvitation();
}

const request: RemotePorts['request'] = (address, action, credential, take, phoneMic = false) => {
  if (!client) return Promise.reject(new Error('Desktop remote requires the native Pulse app.'));
  return client.request(
    address.host,
    address.port,
    address.pin,
    action,
    credential,
    take ?? null,
    phoneMic,
  );
};
export const remote = new RemoteController({
  request,
  async discover(pin) {
    return client?.discover?.(pin) ?? null;
  },
  async load() {
    const raw = await SecureStore.getItemAsync(key);
    return raw ? (JSON.parse(raw) as PairedDesktop) : null;
  },
  save: (session) => saveRecord(key, session),
  linked: {
    getSnapshot: linkedCapture.getSnapshot,
    subscribe: linkedCapture.subscribe,
    request: (id) => linkedCapture.request(id),
    async loadPending() {
      const raw = await SecureStore.getItemAsync(pendingKey);
      return raw ? (JSON.parse(raw) as LinkedSession) : null;
    },
    savePending: (session) => saveRecord(pendingKey, session),
  },
  id: randomUUID,
  async ensureDraft(id) {
    if (!id) return createDraft({ name: 'Desktop capture' });
    if (!(await draftTakesClips(id))) throw new Error('Choose an editable project.');
    return id;
  },
  // Older builds committed only the segment. Keep that fallback for in-flight upgrades.
  wasImported: async (id) => hasLocalReceipt(localReceiptKey, id) || segmentExists(id),
  async importClip(file, take) {
    if (!(await draftTakesClips(take.draft)))
      throw new Error('The selected project cannot accept clips.');
    const source = take.phoneMic ? await narratedDesktopClip(take.id, file) : file;
    // Legacy Macs only supported a microphone. Respect intentional video-only captures.
    const { uri, status } =
      !take.phoneMic && take.macAudio === 'off'
        ? { uri: source, status: 'ok' as const }
        : await prepareDesktopAudio(source, take.phoneMic || take.macAudio !== 'system');
    try {
      const result = await addExternalClip(uri, take.draft, take.id, {
        signal: new AbortController().signal,
        anchor: take.anchor,
        localReceiptKey,
      });
      if (result.status !== 'added')
        throw new Error('Could not import the desktop clip. The original remains on your Mac.');
      if (status !== 'ok' && status !== 'boosted') return status;
    } finally {
      if (uri !== source) deleteQuietly(uri);
      if (source !== file) deleteQuietly(source);
    }
  },
  startNarration: startPhoneNarration,
  stopNarration: stopPhoneNarration,
  markVideoStart: markPhoneVideoStarted,
  clearNarration: clearPhoneNarration,
  removeTemp: deleteQuietly,
});
