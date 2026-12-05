import { router, useLocalSearchParams } from 'expo-router';

import { OnDeviceAiSheet } from '@/features/transcription/on-device-ai-sheet';

const dismiss = () => (router.canGoBack() ? router.back() : router.replace('/'));

/** The on-device AI sheet: pick or remove the captions model. */
export default function OnDeviceAiRoute() {
  const { draftId } = useLocalSearchParams<{ draftId?: string }>();
  return (
    <OnDeviceAiSheet
      draftId={typeof draftId === 'string' ? draftId : undefined}
      onDismiss={dismiss}
    />
  );
}
