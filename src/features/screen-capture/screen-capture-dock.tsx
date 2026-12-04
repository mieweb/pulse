import { type ReactNode, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useScreenTake } from '@/features/recorder/screen-take';

import { screenCapturePort, stopScreenCapture } from './screen-capture';
import { ScreenStopBar } from './screen-stop-bar';
import { useStopPillOnScreen } from './screen-stop-pill';

/**
 * A screen take's Stop on every screen (#354): the take keeps recording when Pulse is left (other
 * apps are what "Share entire screen" records), so wherever the person is in Pulse, while a take
 * is live and nothing on top shows its own Stop (the pill in the recorder or editor of the take's
 * draft, or the bar at the foot of a full-screen sheet), a bar docked under the screens shows how
 * long it has run, the project it goes to, and Stop. Stop is the recorder's, so the clip lands in
 * that project at its saved insert point.
 *
 * Docked rather than floating, so it covers no screen's controls: while it shows, the screens
 * above it get no bottom inset (the bar keeps it, above the gesture or button bar). The tree
 * around `children` never changes shape, so showing it never remounts the screens.
 */
export function ScreenCaptureDock({ children }: { children: ReactNode }) {
  const take = useScreenTake(screenCapturePort);
  const stopOnScreen = useStopPillOnScreen();
  const shown = take.phase !== 'idle' && !stopOnScreen;
  const insets = useSafeAreaInsets();
  const screenInsets = useMemo(() => (shown ? { ...insets, bottom: 0 } : insets), [shown, insets]);
  return (
    <>
      <View style={styles.screens}>
        <SafeAreaInsetsContext.Provider value={screenInsets}>
          {children}
        </SafeAreaInsetsContext.Provider>
      </View>
      {shown && (
        <ScreenStopBar
          inDock
          began={take.began}
          draftId={take.draftId}
          stopping={take.phase === 'stopping'}
          onStop={() => void stopScreenCapture()}
          bottomInset={insets.bottom}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  screens: { flex: 1 },
});
