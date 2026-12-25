import { router, useIsFocused } from 'expo-router';
import { Platform } from 'react-native';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { nearbyOffersAvailable } from '@/features/collab/use-nearby-offer';
import { NewProjectScreen } from '@/features/project-summary/new-project-screen';
import { rememberCaptureProject } from '@/features/screen-capture/active-project';
import { closeToHome } from '@/shell/standalone/navigation';

const startBlank = () => {
  // An explicit blank project supersedes the previous quick-capture destination before its first beat.
  rememberCaptureProject(null);
  router.replace({ pathname: '/recorder', params: { blankProject: '1' } });
};
const openProject = (draftId: string) =>
  router.replace({ pathname: '/recorder', params: { draftId } });
const reviewSummary = (draftId: string) =>
  router.push({ pathname: '/editor', params: { draftId } });

export default function NewProjectRoute() {
  const focused = useIsFocused();
  return (
    <ScreenFocusProvider focused={focused}>
      <NewProjectScreen
        onClose={closeToHome}
        onBlankProject={startBlank}
        onDesktopRemote={Platform.OS === 'ios' ? () => router.push('/desktop-remote') : undefined}
        onCollaborate={nearbyOffersAvailable ? () => router.replace('/join-pulse') : undefined}
        onCreated={openProject}
        onOpenSummary={reviewSummary}
      />
    </ScreenFocusProvider>
  );
}
