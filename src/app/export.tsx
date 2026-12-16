import { openBrowserAsync } from 'expo-web-browser';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import type { ExportCloseResult, ExportPrimaryAction } from '@/features/export/contract';
import { ExportScreen } from '@/features/export/export-screen';
import { UploadTargetsScope } from '@/features/upload/core/target-provider';
import { closeToHome } from '@/shell/standalone/navigation';
import { automaticPictureInPicture } from '@/shell/standalone/picture-in-picture';

const POLICY = { allowShare: true, allowSaveToPhotos: true };
const UPLOAD_POOL: ExportPrimaryAction = { kind: 'upload-pool' };

/** The export route: params in, ✕ back (home, while an upload holds the draft). */
export default function ExportRoute() {
  const focused = useIsFocused();
  const { draftId } = useLocalSearchParams<{ draftId?: string }>();
  const onClose = useCallback(({ draftLocked }: ExportCloseResult) => {
    // Locked: skip the recorder underneath (an editable timeline under a locked draft).
    if (!draftLocked) closeToHome();
    else if (router.canDismiss()) router.dismissAll();
    else router.replace('/');
  }, []);
  return (
    <ScreenFocusProvider focused={focused}>
      {/* The pool's destinations for this draft, and its picker (the shell's upload provider). */}
      <UploadTargetsScope key={draftId} draftId={draftId ?? ''}>
        <ExportScreen
          draftId={draftId ?? ''}
          primaryAction={UPLOAD_POOL}
          policy={POLICY}
          automaticPictureInPicture={automaticPictureInPicture}
          onClose={onClose}
          onOpenWebReturn={openBrowserAsync}
        />
      </UploadTargetsScope>
    </ScreenFocusProvider>
  );
}
