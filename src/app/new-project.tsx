import { router, useIsFocused } from 'expo-router';

import type { TutorFormat } from '@/core/tutor';
import { ScreenFocusProvider } from '@/core/navigation/focus';
import { deviceOffersAvailable, nearbyOffersAvailable } from '@/features/collab/use-nearby-offer';
import { supportsDesktop } from '@/features/desktop-remote/session';
import { NewProjectScreen } from '@/features/project-summary/new-project-screen';
import { rememberCaptureProject } from '@/features/screen-capture/active-project';
import { closeToHome } from '@/shell/standalone/navigation';

const startBlank = (tutorFormat: TutorFormat) => {
  // An explicit blank project supersedes the previous quick-capture destination before its first beat.
  rememberCaptureProject(null);
  router.replace({ pathname: '/recorder', params: { blankProject: '1', tutorFormat } });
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
        onDesktopRemote={supportsDesktop ? () => router.push('/desktop-remote') : undefined}
        onCollaborate={nearbyOffersAvailable ? () => router.replace('/join-pulse') : undefined}
        onBrowseDevices={deviceOffersAvailable ? () => router.replace('/my-devices') : undefined}
        onCreated={openProject}
        onOpenSummary={reviewSummary}
      />
    </ScreenFocusProvider>
  );
}
