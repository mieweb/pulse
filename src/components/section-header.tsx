import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Spacing } from '@/constants/theme';

import { ThemedText } from './themed-text';

/**
 * The app's one section heading above a card or list (About's sections, export's Upload, On-device
 * AI's captions models): small uppercase secondary text, inset to the card's content, with an
 * optional small action at the right end.
 */
export function SectionHeader({
  title,
  action,
  style,
}: {
  title: string;
  action?: ReactNode;
  /** E.g. no inset, over content that isn't in a card. */
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.header, style]}>
      <ThemedText
        type="caption1"
        themeColor="textSecondary"
        accessibilityRole="header"
        style={styles.title}>
        {title.toUpperCase()}
      </ThemedText>
      {action}
    </View>
  );
}

const styles = StyleSheet.create({
  // Wraps when the title and action don't fit side by side (large text, a narrow sheet): the
  // action moves under the title instead of running into it.
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: Spacing.three,
    rowGap: Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  title: { letterSpacing: 0.5 },
});
