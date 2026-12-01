import { type ComponentProps, useState } from 'react';
import { StyleSheet, type TextLayoutEvent, useWindowDimensions, View } from 'react-native';

import { Spacing } from '@/constants/theme';

import { PrimaryButton } from './primary-button';

type ButtonProps = Omit<ComponentProps<typeof PrimaryButton>, 'onLabelLayout' | 'style'>;

/**
 * A sheet's paired actions: side by side in one row, the choice on the right. When a label doesn't
 * fit its half on one line (a narrow screen at the largest text sizes, where "Connect" broke as
 * "Connec / t"), they stack full width instead, the choice on top, as Android's and iOS's own
 * dialogs do. Measured again whenever the window's width or text size changes.
 */
export function ButtonPair({
  secondary,
  primary,
}: {
  secondary: ButtonProps;
  primary: ButtonProps;
}) {
  const { width, fontScale } = useWindowDimensions();
  const fit = `${width}:${fontScale}`;
  const [stackedFor, setStackedFor] = useState<string | null>(null);
  const stacked = stackedFor === fit;
  // Only the row measures: stacked, each label has the full width, and a long one may wrap there.
  const onLabelLayout = stacked
    ? undefined
    : (e: TextLayoutEvent) => {
        if (e.nativeEvent.lines.length > 1) setStackedFor(fit);
      };

  return stacked ? (
    <View style={styles.stack}>
      <PrimaryButton {...primary} />
      <PrimaryButton {...secondary} />
    </View>
  ) : (
    <View style={styles.row}>
      <PrimaryButton {...secondary} onLabelLayout={onLabelLayout} style={styles.half} />
      <PrimaryButton {...primary} onLabelLayout={onLabelLayout} style={styles.half} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignSelf: 'stretch', flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.two },
  stack: { alignSelf: 'stretch', gap: Spacing.two, marginTop: Spacing.two },
  half: { flex: 1 },
});
