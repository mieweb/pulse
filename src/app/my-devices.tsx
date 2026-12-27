import { router, useIsFocused } from 'expo-router';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { MyDevicesScreen } from '@/features/collab/my-devices-screen';
import { remote, supportsDesktop } from '@/features/desktop-remote/session';
import { closeToHome } from '@/shell/standalone/navigation';

export default function MyDevicesRoute() {
  const focused = useIsFocused();
  return (
    <ScreenFocusProvider focused={focused}>
      <MyDevicesScreen
        onClose={closeToHome}
        onMacDisplay={
          supportsDesktop
            ? (mac) => {
                // Keep the personal link and device identity out of navigation history.
                void remote.load().then(() => remote.select(mac));
                router.push({ pathname: '/desktop-remote', params: { from: 'devices' } });
              }
            : undefined
        }
        onOpenDraft={(draftId) => router.replace({ pathname: '/editor', params: { draftId } })}
      />
    </ScreenFocusProvider>
  );
}
