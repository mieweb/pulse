import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { downloadProgress, ownerLabel, type SharedProject } from './sharing-view';

type Transfer = Pick<SharedProject, 'activity' | 'download'>;

/** The same per-file progress appears on Home and in the open sharing sheet. */
export function DownloadProgress({ project }: { project: Transfer }) {
  const theme = useTheme();
  const { label, value } = downloadProgress(project);
  const moving = !project.download || !!project.download.active;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: moving }}
      accessibilityValue={value == null ? undefined : { min: 0, now: value, max: 100 }}
      style={styles.progress}>
      <View style={styles.line}>
        {moving && value == null && <ActivityIndicator size="small" color={theme.accent} />}
        <ThemedText type="subheadline" style={styles.label}>
          {label}
        </ThemedText>
      </View>
      {value != null && (
        <View style={[styles.track, { backgroundColor: theme.backgroundSelected }]}>
          <View style={[styles.track, { backgroundColor: theme.accent, width: `${value}%` }]} />
        </View>
      )}
    </View>
  );
}

export function IncomingProjectCard({
  project,
  onPress,
}: {
  project: SharedProject;
  onPress: () => void;
}) {
  const theme = useTheme();
  const title = project.title || 'Untitled';
  const owner = ownerLabel(project);
  const status = project.error ? 'Sync error' : downloadProgress(project).label;
  return (
    <Pressable
      testID="drafts.incoming"
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${owner}, ${status}`}
      accessibilityHint="Shows sharing and download details"
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: pressed ? theme.backgroundSelected : theme.card },
      ]}>
      <View style={[styles.icon, { backgroundColor: theme.cardRaised }]}>
        <Icon
          name={project.error ? 'exclamationmark.circle.fill' : 'arrow.down.to.line'}
          size={22}
          tintColor={theme.accent}
        />
      </View>
      <View style={styles.body}>
        <ThemedText type="headline" numberOfLines={2}>
          {title}
        </ThemedText>
        <ThemedText type="footnote" themeColor="textSecondary" numberOfLines={2}>
          {owner}
        </ThemedText>
        {project.error ? (
          <ThemedText type="subheadline">{status}</ThemedText>
        ) : (
          <DownloadProgress project={project} />
        )}
      </View>
      <Icon name="chevron.right" size={14} tintColor={theme.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
    ...CardShadow,
  },
  icon: {
    width: 44,
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.card - Spacing.two,
  },
  body: { flex: 1, gap: 2 },
  progress: { gap: Spacing.one },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  label: { flexShrink: 1, fontVariant: ['tabular-nums'] },
  track: { height: 5, borderRadius: 3 },
});
