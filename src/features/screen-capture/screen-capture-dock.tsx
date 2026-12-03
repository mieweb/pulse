import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { type ReactNode, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { draftDisplayName, draftPlaceQuery } from '@/db/drafts';
import { useScreenTake } from '@/features/recorder/screen-take';
import { usePlaceLabels } from '@/features/upload/pairing/use-destinations';
import { useTheme } from '@/hooks/use-theme';

import { screenCapturePort, stopScreenCapture } from './screen-capture';
import { ScreenStopPill, useStopPillOnScreen } from './screen-stop-pill';

/**
 * A screen take's Stop on every screen (#354): the take keeps recording when Pulse is left (other
 * apps are what "Share entire screen" records), so wherever the person is in Pulse, while a take
 * is live and the screen on top doesn't show its own pill (the recorder or editor of the take's
 * draft), a bar docked under the screens shows how long it has run, the project it goes to, and
 * Stop. Stop is the recorder's, so the clip lands in that project at its saved insert point.
 *
 * Docked rather than floating, so it covers no screen's controls: while it shows, the screens
 * above it get no bottom inset (the bar keeps it, above the gesture or button bar). The tree
 * around `children` never changes shape, so showing it never remounts the screens.
 */
export function ScreenCaptureDock({ children }: { children: ReactNode }) {
  const take = useScreenTake(screenCapturePort);
  const pillOnScreen = useStopPillOnScreen();
  const shown = take.phase !== 'idle' && !pillOnScreen;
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
        <DockBar
          began={take.began}
          draftId={take.draftId}
          stopping={take.phase === 'stopping'}
          bottomInset={insets.bottom}
        />
      )}
    </>
  );
}

function DockBar({
  began,
  draftId,
  stopping,
  bottomInset,
}: {
  began: number | null;
  draftId: string | null;
  stopping: boolean;
  bottomInset: number;
}) {
  const theme = useTheme();
  const placeLabels = usePlaceLabels();
  const { data } = useLiveQuery(draftPlaceQuery(draftId ?? ''), [draftId]);
  const row = data[0];
  const project = row ? draftDisplayName(row.name, placeLabels(row.server, row.ref)) : null;
  return (
    <View
      style={[
        styles.bar,
        {
          paddingBottom: bottomInset + Spacing.two,
          backgroundColor: theme.background,
          borderTopColor: theme.border,
        },
      ]}>
      {project != null && (
        <ThemedText
          type="footnote"
          themeColor="textSecondary"
          numberOfLines={1}
          style={styles.project}
          // The pill's label says it.
          importantForAccessibility="no"
          accessibilityElementsHidden>
          {`Saves to ${project}`}
        </ThemedText>
      )}
      <ScreenStopPill
        inDock
        overVideo={false}
        began={began}
        starting={false}
        stopping={stopping}
        onStop={() => void stopScreenCapture()}
        accessibilityLabel={
          project != null ? `Stop screen recording. Saves to ${project}` : 'Stop screen recording'
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screens: { flex: 1 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.three,
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  project: { flexShrink: 1 },
});
