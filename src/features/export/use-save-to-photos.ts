import { usePermissions } from 'expo-media-library';
// The new class API's Asset.create() requires FULL library access (it re-fetches the created
// asset), so it throws under the write-only "Add Photos Only" grant we ask for. The legacy
// save path only needs NSPhotoLibraryAddUsageDescription and works write-only.
import { saveToLibraryAsync } from 'expo-media-library/legacy';
import { useState } from 'react';
import { Alert, Linking } from 'react-native';

import { useToast } from '@/features/toast/toast-provider';
import { userMessage } from '@/utils/user-message';

export type SaveStatus = 'idle' | 'saving' | 'saved';

/**
 * Saves an exported video into the device Photos library. Permission is requested
 * just-in-time on the first save (§2.3) — write-only access, so iOS shows the lighter
 * "Add Photos Only" prompt and Android 13+ asks for the granular media permissions.
 */
export function useSaveToPhotos(exportKey: string) {
  const [permission, requestPermission] = usePermissions({
    writeOnly: true,
    granularPermissions: ['photo', 'video'],
  });
  const [last, setLast] = useState<{ key: string; status: SaveStatus } | null>(null);
  const status = last?.key === exportKey ? last.status : 'idle';
  const setStatus = (value: SaveStatus) => setLast({ key: exportKey, status: value });
  const { showToast } = useToast();

  async function save(fileUri: string) {
    if (status !== 'idle') return;

    setStatus('saving');
    try {
      if (!permission?.granted) {
        if (permission && !permission.canAskAgain) {
          setStatus('idle');
          Alert.alert(
            'Photos access needed',
            'Allow Pulse to add videos to your photo library in Settings.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => void Linking.openSettings() },
            ],
          );
          return;
        }
        const next = await requestPermission();
        if (!next.granted) {
          setStatus('idle');
          return;
        }
      }

      await saveToLibraryAsync(fileUri);
      setStatus('saved');
      // A toast, not an Alert — the button itself already flips to "Saved".
      showToast('Saved to Photos');
    } catch (e) {
      setStatus('idle');
      // Nothing to decide, so a toast; the permission prompt above stays an Alert because it
      // offers Settings.
      showToast({
        kind: 'error',
        title: 'Couldn’t save the video',
        message: userMessage(e, 'Try again.', 'photos'),
      });
    }
  }

  return { status, save };
}
