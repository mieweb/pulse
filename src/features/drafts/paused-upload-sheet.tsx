import { ScrollView } from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { uploads } from '@/features/upload/core/upload-manager';
import { useDraftUploadState } from '@/features/upload/core/use-uploads';

export function PausedUploadSheet({ draftId, onClose }: { draftId: string; onClose: () => void }) {
  const state = useDraftUploadState(draftId);
  if (state.status !== 'paused') return null;
  return (
    <BottomActionSheet onClose={onClose}>
      <ScrollView bounces={false}>
        <ThemedText type="headline" accessibilityRole="header">
          Upload paused
        </ThemedText>
        <ThemedText>{state.server}</ThemedText>
        <ThemedText>{state.message}</ThemedText>
      </ScrollView>
      <PrimaryButton
        label="Retry upload"
        icon="arrow.clockwise"
        testID="drafts.retryUpload"
        onPress={() => {
          onClose();
          void uploads.retry(draftId);
        }}
      />
      <PrimaryButton
        variant="card"
        label="Cancel upload"
        testID="drafts.cancelUpload"
        onPress={() => {
          onClose();
          void uploads.cancel(draftId);
        }}
      />
      <PrimaryButton
        variant="card"
        label="Close"
        onPress={onClose}
        testID="drafts.closeUploadOptions"
      />
    </BottomActionSheet>
  );
}
