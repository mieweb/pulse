import { Pressable, StyleSheet, Text, View } from 'react-native';

import { GlassPill } from '@/components/glass-pill';
import { Icon, type IconName } from '@/components/icon';
import { Opacity, Spacing } from '@/constants/theme';
import { useTextSizeKey } from '@/hooks/use-text-size-key';

/** A labelled glass button in the recorder's bottom row. */
export function RecorderCommandButton({
  title,
  label,
  icon,
  expanded,
  disabled,
  onPress,
  testID,
}: {
  title: string;
  label: string;
  icon: IconName;
  expanded?: boolean;
  disabled: boolean;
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
        <GlassPill style={styles.pill}>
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
    paddingHorizontal: 12,
    borderRadius: 22,
  },
  label: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  text: { color: '#fff', fontSize: 15, fontWeight: '600' },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
