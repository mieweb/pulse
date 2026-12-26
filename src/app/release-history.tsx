import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { CardShadow, Opacity, Radius, Spacing } from '@/constants/theme';
import { ReleaseNoteList } from '@/features/about/release-note-list';
import { readReleaseNotes, releaseDateLabel } from '@/features/about/release-notes';
import { useTheme } from '@/hooks/use-theme';

const releases = readReleaseNotes(Constants.expoConfig).history;

export default function ReleaseHistoryScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [closeHeight, setCloseHeight] = useState(0);
  return (
    <View collapsable={false} style={styles.fill}>
      <ScrollView
        scrollIndicatorInsets={{ bottom: closeHeight }}
        contentContainerStyle={[styles.content, { paddingBottom: closeHeight + Spacing.four }]}>
        <ThemedText type="title2" accessibilityRole="header">
          Release history
        </ThemedText>
        <ThemedText themeColor="textSecondary">
          Previous releases included with this build of Pulse.
        </ThemedText>
        {releases.length === 0 ? (
          <ThemedText themeColor="textSecondary">
            Release history isn’t available for this build.
          </ThemedText>
        ) : (
          releases.map((release) => (
            <View key={release.version} style={[styles.card, { backgroundColor: theme.card }]}>
              <View style={styles.releaseHeader}>
                <ThemedText type="headline" accessibilityRole="header">
                  Version {release.version}
                </ThemedText>
                {releaseDateLabel(release.date) && (
                  <ThemedText type="footnote" themeColor="textSecondary">
                    {releaseDateLabel(release.date)}
                  </ThemedText>
                )}
              </View>
              <ReleaseNoteList release={release} />
            </View>
          ))
        )}
      </ScrollView>
      <View
        onLayout={(event) => setCloseHeight(event.nativeEvent.layout.height)}
        style={[
          styles.closeBar,
          {
            backgroundColor: theme.groupedBackground,
            borderColor: theme.border,
            paddingBottom: Math.max(insets.bottom, Spacing.two),
          },
        ]}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Close release history"
          accessibilityHint="Returns to About"
          style={({ pressed }) => [styles.close, pressed && { opacity: Opacity.pressedGlyph }]}>
          <ThemedText type="subheadlineEmphasized" themeColor="accent">
            Close
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.three },
  closeBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  close: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  card: { borderRadius: Radius.card, borderCurve: 'continuous', ...CardShadow },
  releaseHeader: { paddingHorizontal: Spacing.three, paddingTop: Spacing.three, gap: Spacing.half },
});
