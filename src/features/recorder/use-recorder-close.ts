import { type RefObject, useEffect, useEffectEvent } from 'react';
import { BackHandler } from 'react-native';

import { useScreenFocused } from '@/core/navigation/focus';
import { segmentsForDraft } from '@/db/drafts';
import { flushDraftWrites } from '@/features/editor/draft-writes';
import { useToast } from '@/features/toast/toast-provider';
import { userMessage } from '@/utils/user-message';

import type { RecorderScreenProps } from './contract';

/** Share one guarded exit between the recorder's Close controls and Android system Back. */
export function useRecorderClose({
  openingRef,
  finalizeRecording,
  getDraftId,
  onClose,
  handleAndroidBack,
}: Pick<RecorderScreenProps, 'onClose' | 'handleAndroidBack'> & {
  openingRef: RefObject<boolean>;
  finalizeRecording: () => Promise<boolean>;
  getDraftId: () => string | null;
}) {
  const focused = useScreenFocused();
  const { showToast } = useToast();
  const handleClose = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    try {
      if (!(await finalizeRecording())) {
        openingRef.current = false;
        return;
      }
      await flushDraftWrites();
      // A blank project can have a reserved ID. The live strip can also lag a first
      // take saved by this very tap, or an Undo that removed the last beat.
      const id = getDraftId();
      onClose({ draftId: id, hasClips: !!id && !!segmentsForDraft(id).limit(1).get() });
    } catch (error) {
      openingRef.current = false;
      showToast({
        kind: 'error',
        title: 'Couldn’t close the recorder',
        message: userMessage(error, 'Try again.', 'close recorder'),
      });
    }
  };

  const onBack = useEffectEvent(handleClose);
  useEffect(() => {
    if (!handleAndroidBack || !focused) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // Consume synchronously, even on a repeated press while saving. A native pop
      // would unmount the review and delete the only copy if the save fails.
      void onBack();
      return true;
    });
    return () => subscription.remove();
  }, [focused, handleAndroidBack]);

  return handleClose;
}
