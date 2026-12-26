import { useIsFocused } from 'expo-router';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { MyDevicesScreen } from '@/features/collab/my-devices-screen';
import { closeToHome } from '@/shell/standalone/navigation';

export default function MyDevicesRoute() {
  const focused = useIsFocused();
  return (
    <ScreenFocusProvider focused={focused}>
      <MyDevicesScreen onClose={closeToHome} />
    </ScreenFocusProvider>
  );
}
