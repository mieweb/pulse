import { randomUUID } from 'expo-crypto';
import { Redirect, router, useIsFocused, useLocalSearchParams, useNavigation } from 'expo-router';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { AiEditScreen } from '@/features/ai-edit/ai-edit-screen';
import { isAiEditingEnabled } from '@/features/ai-edit/enabled';
import { closeToHome, editorBelow } from '@/shell/standalone/navigation';

export default function AiEditRoute() {
  const { draftId } = useLocalSearchParams<{ draftId: string }>();
  const focused = useIsFocused();
  const navigation = useNavigation();
  if (!isAiEditingEnabled() || !draftId) return <Redirect href="/" />;
  return (
    <ScreenFocusProvider focused={focused}>
      <AiEditScreen
        draftId={draftId}
        onClose={closeToHome}
        onResult={(id, destination, durationMs) => {
          const result = {
            pathname: '/editor' as const,
            params: { draftId: id, reviewCut: randomUUID(), reviewMs: String(durationMs) },
          };
          if (destination === 'current' && editorBelow(navigation.getState(), id)) {
            router.dismissTo(result);
          } else {
            router.replace(result);
          }
        }}
      />
    </ScreenFocusProvider>
  );
}
