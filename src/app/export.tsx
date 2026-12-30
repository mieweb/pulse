import { openBrowserAsync } from 'expo-web-browser';
import { router, useIsFocused, useLocalSearchParams, useNavigation } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ScreenFocusProvider } from '@/core/navigation/focus';
import { anchorToRouteParam, returnEditorTo } from '@/core/clip-anchor';
import { ExportReview } from '@/features/tutor/export-review';
import { sharing } from '@/features/collab/sharing';
import { Page } from '@/features/collab/sharing-controls';
import { SharingScreen } from '@/features/collab/sharing-screen';
import { projectForDraft, sharingIssue } from '@/features/collab/sharing-view';
import type { ExportCloseResult, ExportPrimaryAction } from '@/features/export/contract';
import { ExportScreen } from '@/features/export/export-screen';
import { UploadTargetsScope } from '@/features/upload/core/target-provider';
import { useDraftUploadState, useUploadAnnouncement } from '@/features/upload/core/use-uploads';
import {
  closeToHome,
  editorBelow,
  exportDestination,
  type ExportCheck,
} from '@/shell/standalone/navigation';
import { automaticPictureInPicture } from '@/shell/standalone/picture-in-picture';

const UPLOAD_POOL: ExportPrimaryAction = { kind: 'upload-pool' };

/** The export route: params in, ✕ back (home, while an upload holds the draft). */
export default function ExportRoute() {
  const { draftId } = useLocalSearchParams<{ draftId?: string }>();
  return <DraftExport key={draftId} draftId={draftId ?? ''} />;
}

function DraftExport({ draftId }: { draftId: string }) {
  const focused = useIsFocused();
  const navigation = useNavigation();
  const uploadStatus = useDraftUploadState(draftId).status;
  const uploading = uploadStatus === 'uploading';
  // Keep the just-completed transfer's playback, share and return actions on screen.
  // Reopening Export starts a fresh check, as does cancelling a transfer.
  const announcement = useUploadAnnouncement(draftId);
  const [seqAtOpen] = useState(announcement?.seq ?? 0);
  const justFinished = (announcement?.seq ?? 0) > seqAtOpen;
  const [target, setTarget] = useState<ExportCheck>('checking');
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
  const destination = exportDestination(target, uploading);
  if (destination === 'checking' || destination === 'retry')
    return (
      <Page
        title="Preparing export"
        back={closeToHome}
        action={
          destination === 'retry'
            ? { label: 'Try again', onPress: () => setTarget('checking') }
            : undefined
        }>
        {destination === 'retry' ? (
          <ThemedText accessibilityRole="alert">Couldn’t verify the latest edits.</ThemedText>
        ) : (
          <ActivityIndicator accessibilityLabel="Checking the latest edits" />
        )}
      </Page>
    );
  if ('projectId' in destination)
    return (
      <SharingScreen
        entry={{ kind: 'manage', projectId: destination.projectId }}
        onClose={closeToHome}
        onOpenDraft={closeToHome}
      />
    );
  return (
    <ScreenFocusProvider focused={focused}>
      {/* The pool's destinations for this draft, and its picker (the shell's upload provider). */}
      <ExportReview
        draftId={draftId}
        showingTransfer={uploading || uploadStatus === 'paused' || justFinished}
        focused={focused}
        onClose={closeToHome}
        onEdit={(clipId) => {
          if (editorBelow(navigation.getState(), draftId)) {
            returnEditorTo(draftId, { before: clipId });
            router.back();
          } else {
            router.replace({ pathname: '/editor', params: { draftId, clipId, view: 'timeline' } });
          }
        }}
        onSaved={() => setTarget('checking')}
        onRecord={(before) =>
          router.push({
            pathname: '/recorder',
            params: { draftId, returnTo: 'hook', anchor: anchorToRouteParam({ before }) },
          })
        }>
        <UploadTargetsScope draftId={draftId}>
          <ExportScreen
            draftId={draftId}
            primaryAction={UPLOAD_POOL}
            policy={destination.policy}
            automaticPictureInPicture={automaticPictureInPicture}
            onClose={onClose}
            onOpenWebReturn={openBrowserAsync}
          />
        </UploadTargetsScope>
      </ExportReview>
    </ScreenFocusProvider>
  );
}
