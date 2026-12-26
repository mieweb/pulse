import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Opacity, Spacing } from '@/constants/theme';
import { useToast } from '@/features/toast/toast-provider';

import type { ReleaseNote } from './release-notes';

/** The same complete summaries on About and in release history, with Dynamic Type wrapping. */
export function ReleaseNoteList({ release }: { release: ReleaseNote | null }) {
  const { showToast } = useToast();

  const openPullRequest = (number: number) =>
    Linking.openURL(`https://github.com/mieweb/pulse/pull/${number}`).catch(() =>
      showToast({ kind: 'error', title: `Couldn’t open pull request #${number} on GitHub` }),
    );

  return (
    <View style={styles.list}>
      {!release ? (
        <ThemedText themeColor="textSecondary">
          Release notes aren’t available for this build.
        </ThemedText>
      ) : release.notes.length === 0 ? (
        <ThemedText themeColor="textSecondary">
          No additional changes were recorded for this release.
        </ThemedText>
      ) : (
        release.notes.map((note, index) => {
          const text = typeof note === 'string' ? note : note.text;
          const numbers = typeof note === 'string' ? [] : note.pullRequests;
          const links = [...new Set(numbers.filter((n) => Number.isSafeInteger(n) && n > 0))];
          return (
            <View key={`${index}-${text}`} style={styles.row}>
              <ThemedText themeColor="textSecondary" accessible={false}>
                •
              </ThemedText>
              <View style={styles.text}>
                <ThemedText>{text}</ThemedText>
                {links.length > 0 && (
                  <View style={styles.links}>
                    {links.map((number) => (
                      <Pressable
                        key={number}
                        accessibilityRole="link"
                        accessibilityLabel={`Pull request #${number} on GitHub`}
                        onPress={() => openPullRequest(number)}
                        style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
                        <ThemedText type="footnote" themeColor="accent" style={styles.label}>
                          GitHub #{number}
                        </ThemedText>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.two, padding: Spacing.three },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  text: { flex: 1 },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.three },
  link: { minWidth: 44, minHeight: 44, maxWidth: '100%', flexGrow: 1, justifyContent: 'center' },
  label: { textDecorationLine: 'underline' },
  pressed: { opacity: Opacity.pressedGlyph },
});
