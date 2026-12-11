import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, useWindowDimensions } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type ManagerAction = {
  key?: string;
  label: string;
  detail?: string;
  onPress: () => void;
};

/** Buttons page through choices in the lower part of the screen, including at large text sizes. */
export function ManagerActions({ actions }: { actions: ManagerAction[] }) {
  const theme = useTheme();
  const { fontScale, height } = useWindowDimensions();
  const perPage = fontScale > 1.2 || height < 700 ? 1 : 2;
  const [page, setPage] = useState(0);
  const pages = Math.ceil(actions.length / perPage);
  const offset = Math.max(0, Math.min(page, pages - 1)) * perPage;
  return (
    <>
      {actions.slice(offset, offset + perPage).map((action) => (
        <Pressable
          key={action.key ?? action.label}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          accessibilityHint={action.detail}
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.option,
            { backgroundColor: pressed ? theme.backgroundSelected : theme.card },
          ]}>
          <ThemedText type="headline" numberOfLines={2} style={styles.center}>
            {action.label}
          </ThemedText>
          {action.detail && (
            <ThemedText
              type="footnote"
              themeColor="textSecondary"
              numberOfLines={2}
              style={styles.center}>
              {action.detail}
            </ThemedText>
          )}
        </Pressable>
      ))}
      {pages > 1 && (
        <PrimaryButton
          label={offset + perPage < actions.length ? 'More choices' : 'First choices'}
          variant="card"
          accessibilityValue={{ text: `Page ${offset / perPage + 1} of ${pages}` }}
          onPress={() => {
            const next = (offset / perPage + 1) % pages;
            setPage(next);
            AccessibilityInfo.announceForAccessibility(
              actions
                .slice(next * perPage, (next + 1) * perPage)
                .map((action) => action.label)
                .join(', '),
            );
          }}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  option: {
    minHeight: 48,
    borderRadius: Radius.button,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    justifyContent: 'center',
    alignItems: 'center',
  },
  center: { textAlign: 'center' },
});
