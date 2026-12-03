import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { type ReactNode, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { db } from '@/db/client';
import { draftDisplayName, draftPlaceQuery } from '@/db/drafts';
import { uploadJobs } from '@/db/schema';
import { isLockedJobState } from '@/db/upload-jobs';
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
  const { data, updatedAt } = useLiveQuery(draftPlaceQuery(draftId ?? ''), [draftId]);
  const { data: jobs } = useLiveQuery(
    db
      .select({ state: uploadJobs.state })
      .from(uploadJobs)
      .where(eq(uploadJobs.draftId, draftId ?? '')),
    [draftId],
  );
  const row = data[0];
  // The same rule the import applies (`draftTakesClips`): a project that is gone, uploading or
  // locked by its upload job can't take the clip, so it goes to a new project instead.
  const takesClips =
    row != null &&
    row.uploadStatus !== 'uploading' &&
    !jobs.some((job) => isLockedJobState(job.state));
  const project = takesClips ? draftDisplayName(row.name, placeLabels(row.server, row.ref)) : null;
  const destination =
    project != null ? `Saves to ${project}` : updatedAt ? 'Saves to a new project' : null;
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
      {destination != null && (
        <ThemedText
          type="footnote"
          themeColor="textSecondary"
          numberOfLines={1}
          style={styles.project}
          // The pill's label says it.
          importantForAccessibility="no"
          accessibilityElementsHidden>
          {destination}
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
          destination != null ? `Stop screen recording. ${destination}` : 'Stop screen recording'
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
