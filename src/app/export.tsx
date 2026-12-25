import { openBrowserAsync } from 'expo-web-browser';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ScreenFocusProvider } from '@/core/navigation/focus';
import { sharing } from '@/features/collab/sharing';
import { Page } from '@/features/collab/sharing-controls';
import { SharingScreen } from '@/features/collab/sharing-screen';
import { projectForDraft, sharingIssue } from '@/features/collab/sharing-view';
import type { ExportCloseResult, ExportPrimaryAction } from '@/features/export/contract';
import { ExportScreen } from '@/features/export/export-screen';
import { UploadTargetsScope } from '@/features/upload/core/target-provider';
import { useDraftUploadState } from '@/features/upload/core/use-uploads';
import { closeToHome } from '@/shell/standalone/navigation';
import { automaticPictureInPicture } from '@/shell/standalone/picture-in-picture';

const POLICY = { allowShare: true, allowSaveToPhotos: true };
const NO_NEW_OUTPUTS = { allowShare: false, allowSaveToPhotos: false };
const UPLOAD_POOL: ExportPrimaryAction = { kind: 'upload-pool' };

/** The export route: params in, ✕ back (home, while an upload holds the draft). */
export default function ExportRoute() {
  const { draftId } = useLocalSearchParams<{ draftId?: string }>();
  return <DraftExport key={draftId} draftId={draftId ?? ''} />;
}

function DraftExport({ draftId }: { draftId: string }) {
  const focused = useIsFocused();
  const uploading = useDraftUploadState(draftId).status === 'uploading';
  const [target, setTarget] = useState<'checking' | 'retry' | 'ready' | { projectId: string }>(
    'checking',
  );
  useEffect(() => {
    if (target === 'ready') {
      // A later conflict or missing recording invalidates the preview. Stay in
      // Sharing through resolution so another export always checks the new cut.
      const check = () => {
        const project = projectForDraft(sharing.getSnapshot().projects, draftId);
        if (project && sharingIssue(project)) setTarget({ projectId: project.id });
      };
      const unsubscribe = sharing.subscribe(check);
      check();
      return unsubscribe;
    }
    if (target !== 'checking') return;
    let current = true;
    void sharing.prepareExport(draftId).then(
      (projectId) => {
        if (current) setTarget(projectId ? { projectId } : 'ready');
      },
      () => {
        if (current) setTarget('retry');
      },
    );
    return () => {
      current = false;
    };
  }, [draftId, target]);
  const onClose = useCallback(({ draftLocked }: ExportCloseResult) => {
    // Locked: skip the recorder underneath (an editable timeline under a locked draft).
    if (!draftLocked) closeToHome();
    else if (router.canDismiss()) router.dismissAll();
    else router.replace('/');
  }, []);
  if (target === 'checking' || target === 'retry')
    return (
      <Page
        title="Preparing export"
        back={closeToHome}
        action={
          target === 'retry'
            ? { label: 'Try again', onPress: () => setTarget('checking') }
            : undefined
        }>
        {target === 'retry' ? (
          <ThemedText accessibilityRole="alert">Couldn’t verify the latest edits.</ThemedText>
        ) : (
          <ActivityIndicator accessibilityLabel="Checking the latest edits" />
        )}
      </Page>
    );
  // An active upload owns the file. Keep its progress, Cancel and locked Close
  // behavior available while preventing another Share or Save to Photos.
  if (target !== 'ready' && !uploading)
    return (
      <SharingScreen
        entry={{ kind: 'manage', projectId: target.projectId }}
        onClose={closeToHome}
        onOpenDraft={closeToHome}
      />
    );
  return (
    <ScreenFocusProvider focused={focused}>
      {/* The pool's destinations for this draft, and its picker (the shell's upload provider). */}
      <UploadTargetsScope draftId={draftId}>
        <ExportScreen
          draftId={draftId}
          primaryAction={UPLOAD_POOL}
          policy={target === 'ready' ? POLICY : NO_NEW_OUTPUTS}
          automaticPictureInPicture={automaticPictureInPicture}
          onClose={onClose}
          onOpenWebReturn={openBrowserAsync}
        />
      </UploadTargetsScope>
    </ScreenFocusProvider>
  );
}
