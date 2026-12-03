import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { MaxTextScale, Spacing } from '@/constants/theme';
import { db } from '@/db/client';
import { draftDisplayName, draftPlaceQuery } from '@/db/drafts';
import { uploadJobs } from '@/db/schema';
import { isLockedJobState } from '@/db/upload-jobs';
import { usePlaceLabels } from '@/features/upload/pairing/use-destinations';
import { useTheme } from '@/hooks/use-theme';

import { ScreenStopPill, useCountStop } from './screen-stop-pill';

/** The destination's narrowest width beside Stop at the default text size: about 12 characters. */
const LABEL_MIN_WIDTH = 80;

/**
 * A screen take's Stop as a bar: how long it has run, the project it goes to, and Stop. The
 * app-wide dock under the screens (`ScreenCaptureDock`, `inDock`), or the foot of a full-screen
 * sheet that covers that dock (the recorder's and editor's sheets place it through the port's
 * `StopBar`). A sheet's bar counts as a Stop on screen, so the dock stays hidden while it shows.
 * `bottomInset`: the safe area the bar keeps below its content.
 */
export function ScreenStopBar({
  began,
  draftId,
  stopping,
  onStop,
  bottomInset,
  inDock = false,
}: {
  began: number | null;
  draftId: string | null;
  stopping: boolean;
  onStop: () => void;
  bottomInset: number;
  /** The app-wide dock's own bar: not counted as a Stop on screen (`useStopPillOnScreen`). */
  inDock?: boolean;
}) {
  useCountStop(!inDock);
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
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
        // Beside Stop while it has room for about a dozen characters at the person's text size;
        // with less (large text, or a narrow phone), the bar wraps it onto its own full-width row
        // above Stop, up to two lines. At Android's largest font size (text capped at
        // MaxTextScale) a 360 dp phone's row fits roughly 25 characters a line, so "Saves to" and
        // a name of about 40 characters show whole, and a longer name ends in "…" on the second
        // line; beside Stop it was cut to "Saves to …". Either way the bar's height is the inset
        // the screens above get, so it covers none of their controls (Home's +).
        <ThemedText
          type="footnote"
          themeColor="textSecondary"
          numberOfLines={2}
          style={[
            styles.project,
            { flexBasis: LABEL_MIN_WIDTH * Math.min(fontScale, MaxTextScale) },
          ]}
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
        onStop={onStop}
        accessibilityLabel={
          destination != null ? `Stop screen recording. ${destination}` : 'Stop screen recording'
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    rowGap: Spacing.two,
    columnGap: Spacing.three,
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  project: { flexGrow: 1, flexShrink: 1 },
});
