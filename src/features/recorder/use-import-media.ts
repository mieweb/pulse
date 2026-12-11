import {
  type ImagePickerAsset,
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform } from 'react-native';

import type { ClipAnchor } from '@/core/clip-anchor';
import { useToast } from '@/features/toast/toast-provider';
import { describeError } from '@/features/upload/core/upload-log';
import { deleteQuietly } from '@/utils/file-store';
import {
  importFailureCopy,
  isOutOfSpace,
  mediaBatchFailureTitle,
  mediaBatchNotice,
  mediaStoppedMessage,
} from '@/utils/import-copy';
import { userMessage } from '@/utils/user-message';

import { addMediaClips, type MediaBatchStep, type PickedMedia } from './add-media-clips';
import { importLog } from './import-log';
import { usePhotosAccess } from './photos-access';

const SELECTION_LIMIT = 20;

function pickedMedia(asset: ImagePickerAsset): PickedMedia {
  const { type, uri, mimeType } = asset;
  if (type === 'video' || type === 'pairedVideo') return { uri, type: 'video' };
  if (type === 'image' || type === 'livePhoto') return { uri, type: 'image' };
  // Some Android providers omit the asset type but supply a MIME type.
  if (mimeType?.startsWith('image/')) return { uri, type: 'image' };
  if (mimeType?.startsWith('video/')) return { uri, type: 'video' };
  return { uri, type: 'unknown' };
}

/** One ordered library selection for the editor and recorder. Each committed clip survives a cancel. */
export function useImportMedia() {
  const { showToast } = useToast();
  const ensurePhotosAccess = usePhotosAccess();
  const [progress, setProgress] = useState<MediaBatchStep | 'picking' | null>(null);
  const step = progress === 'picking' ? null : progress;
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function importMedia(
    draftId: string | (() => Promise<string>),
    anchor: () => ClipAnchor,
    {
      readClipboard,
      onWriting,
      onAdded,
    }: {
      readClipboard?: () => Promise<PickedMedia>;
      onWriting?: (segmentId: string) => void;
      onAdded?: (segmentId: string) => void;
    } = {},
  ): Promise<void> {
    if (active.current) return;
    const abort = new AbortController();
    active.current = abort;
    setProgress('picking');
    let picked: PickedMedia[] = [];
    // Keep each picker copy only until its last use, including if two items share a URI.
    const lastUse = new Map<string, number>();
    let added = 0;
    let appStateSub: ReturnType<typeof AppState.addEventListener> | undefined;
    try {
      if (readClipboard) {
        picked = [await readClipboard()];
      } else {
        if (!(await ensurePhotosAccess()) || abort.signal.aborted) return;
        const result = await launchImageLibraryAsync({
          mediaTypes: ['videos', 'images'],
          allowsMultipleSelection: true,
          orderedSelection: true,
          selectionLimit: SELECTION_LIMIT,
          // Request the original files. Pulse handles video conversion and renders stills.
          preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current,
        });
        if (result.canceled || !result.assets.length) return;
        picked = result.assets.map(pickedMedia);
      }
      picked.forEach(({ uri }, index) => lastUse.set(uri, index));
      if (abort.signal.aborted) return;

      setProgress({ index: 0, total: picked.length, fraction: 0 });
      importLog.info(`picked ${picked.length} for the timeline`);
      // The system picker can background the app on Android. Start observing after it returns.
      appStateSub = AppState.addEventListener('change', (state) => {
        if (state === 'background') abort.abort();
      });
      // iOS can finish copying a large selection after Pulse has already left the foreground.
      if (Platform.OS === 'ios' && AppState.currentState === 'background') {
        Alert.alert('Import stopped', mediaStoppedMessage(picked.length, 0, 0));
        return;
      }
      const outcome = await addMediaClips(picked, draftId, {
        signal: abort.signal,
        anchor,
        onProgress: setProgress,
        onWriting,
        onItemFinished: (index) => {
          const uri = picked[index].uri;
          if (lastUse.get(uri) === index) {
            deleteQuietly(uri);
            lastUse.delete(uri);
          }
        },
        onAdded: (id) => {
          added++;
          onAdded?.(id);
        },
      });
      if (active.current !== abort) return;
      if (outcome.cancelled) {
        // An alert survives until the person returns from the background.
        Alert.alert(
          'Import stopped',
          mediaStoppedMessage(picked.length, outcome.added.length, outcome.skipped.length),
        );
      } else {
        const notice = mediaBatchNotice(picked, outcome.skipped);
        if (notice) showToast(notice);
      }
    } catch (error) {
      const why = describeError(error);
      importLog.warn(`import failed after ${added} of ${picked.length}: ${why}`);
      if (active.current === abort) {
        showToast({
          kind: 'error',
          title: mediaBatchFailureTitle(picked.length, added),
          message: isOutOfSpace(why)
            ? importFailureCopy(why)
            : userMessage(error, 'Try again.', 'import'),
        });
      }
    } finally {
      appStateSub?.remove();
      for (const uri of lastUse.keys()) deleteQuietly(uri);
      if (active.current === abort) {
        active.current = null;
        setProgress(null);
      }
    }
  }

  return {
    importMedia,
    importing: progress !== null,
    progress: step ? (step.index + step.fraction) / step.total : null,
    stepText: step ? `Adding ${step.index + 1} of ${step.total}` : undefined,
    stepCount: step && step.total > 1 ? `${step.index + 1}/${step.total}` : undefined,
  };
}
