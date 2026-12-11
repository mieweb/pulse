import { router, useIsFocused } from 'expo-router';
import { useEffect } from 'react';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { isCalloutTestApp, prepareCalloutDemo } from '@/dev/callout-demo';
import { DraftsScreen } from '@/features/drafts/drafts-screen';
import { useOnboardingRedirect } from '@/features/onboarding/use-onboarding-redirect';

const newProject = () => router.push('/new-project');
const openDraft = (draftId: string) => router.push({ pathname: '/editor', params: { draftId } });
const openEndpoints = () => router.push('/endpoints');
const openAbout = () => router.push('/about');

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
  return (
    <ScreenFocusProvider focused={focused}>
      <DraftsScreen
        onRecord={newProject}
        onOpenDraft={openDraft}
        onAbout={openAbout}
        onEndpoints={openEndpoints}
      />
    </ScreenFocusProvider>
  );
}
