import { Pressable, StyleSheet, Text, View } from 'react-native';

import { GlassPill } from '@/components/glass-pill';
import { Icon, type IconName } from '@/components/icon';
import { Opacity, Spacing } from '@/constants/theme';
import { COMMAND_PADDING, NARROW_COMMAND_PADDING } from '@/features/recorder/command-row-fit';
import { useTextSizeKey } from '@/hooks/use-text-size-key';

/** A labelled glass button in the recorder's bottom row. */
export function RecorderCommandButton({
  title,
  label,
  icon,
  expanded,
  disabled,
  narrow = false,
  onPress,
  testID,
}: {
  title: string;
  label: string;
  icon: IconName;
  expanded?: boolean;
  disabled: boolean;
  /** Less side padding, for a row short of room (`commandRowLayout`). */
  narrow?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const textSizeKey = useTextSizeKey();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded, disabled }}
      testID={testID}>
      {({ pressed }) => (
        <GlassPill style={[styles.pill, narrow && styles.narrow]}>
          <View
            collapsable={false}
            style={[styles.label, disabled ? styles.disabled : pressed && styles.pressed]}>
            <Icon name={icon} size={20} tintColor="#fff" />
            <Text
              key={textSizeKey}
              style={styles.text}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}>
              {title}
            </Text>
          </View>
        </GlassPill>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: COMMAND_PADDING,
    borderRadius: 22,
  },
  narrow: { paddingHorizontal: NARROW_COMMAND_PADDING },
  label: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  text: { color: '#fff', fontSize: 15, fontWeight: '600' },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
