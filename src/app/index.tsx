import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { isCalloutTestApp, prepareCalloutDemo } from '@/dev/callout-demo';
import { DraftsScreen } from '@/features/drafts/drafts-screen';
import { useOnboardingRedirect } from '@/features/onboarding/use-onboarding-redirect';

const newProject = () => router.push('/new-project');
const openDraft = (draftId: string, clipId?: string) =>
  router.push({ pathname: '/editor', params: { draftId, ...(clipId ? { clipId } : {}) } });
const openAbout = () => router.push('/about');
const closeLibrary = () => router.setParams({ browse: undefined });

/**
 * Home's route: the drafts screen with its exits mapped to router pushes, told whether it is the
 * one on top. First run pushes the welcome over it (onboarding is standalone only).
 */
export default function HomeRoute() {
  useOnboardingRedirect(!isCalloutTestApp);
  useEffect(() => {
    void prepareCalloutDemo().catch((error) => console.error('[callout sample]', error));
  }, []);
  const focused = useIsFocused();
  const { browse } = useLocalSearchParams<{ browse?: string }>();
  return (
    <ScreenFocusProvider focused={focused}>
      <DraftsScreen
        onRecord={newProject}
        onOpenDraft={openDraft}
        onAbout={openAbout}
        onCloseLibrary={browse === 'library' ? closeLibrary : undefined}
      />
    </ScreenFocusProvider>
  );
}
