import { router, useIsFocused } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { isCalloutTestApp, prepareCalloutDemo } from '@/dev/callout-demo';
import { DraftsScreen } from '@/features/drafts/drafts-screen';
import { useOnboardingRedirect } from '@/features/onboarding/use-onboarding-redirect';
import { useIOSSetupTip } from '@/shell/standalone/ios-setup-tip';

const newProject = () => router.push('/new-project');
const openDraft = (draftId: string) => router.push({ pathname: '/editor', params: { draftId } });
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
  const setupTip = useIOSSetupTip(focused && Platform.OS === 'ios');
  return (
    <ScreenFocusProvider focused={focused}>
      <DraftsScreen
        onRecord={newProject}
        onOpenDraft={openDraft}
        onAbout={openAbout}
        aboutTip={setupTip}
      />
    </ScreenFocusProvider>
  );
}
