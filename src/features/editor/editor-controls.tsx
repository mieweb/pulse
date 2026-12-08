import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { useTheme } from '@/hooks/use-theme';
import { haptics } from '@/utils/haptics';

/** Two presentations of the same timeline. The stored view keys predate the display names. */
export function ViewSwitcher({
  view,
  onChange,
}: {
  view: 'clips' | 'timeline';
  onChange: (view: 'clips' | 'timeline') => void;
}) {
  const options = [
    { key: 'clips', label: 'Cards', icon: 'rectangle.split.3x1' },
    { key: 'timeline', label: 'Tracks', icon: 'waveform' },
  ] as const;
  return (
    <View style={styles.switcher} accessibilityRole="tablist">
      {options.map((o) => {
        const on = view === o.key;
        const color = on ? '#17171a' : '#fff';
        return (
          <Pressable
            key={o.key}
            onPress={() => {
              if (on) return;
              haptics.tap();
              onChange(o.key);
            }}
            testID={`editor.view.${o.key}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${o.label} view`}
            style={[styles.switchOption, on && styles.selectedOption]}>
            <Icon name={o.icon} size={16} weight="semibold" tintColor={color} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.35}
              style={[styles.switchLabel, { color }]}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A full touch target for an editor command, dimmed while pressed or disabled. */
export function CommandButton({
  icon,
  label,
  onPress,
  onLongPress,
  accessibilityHint,
  disabled,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  onLongPress?: () => void;
  accessibilityHint?: string;
  disabled?: boolean;
  /** For UI automation. */
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [styles.commandButton, (disabled || pressed) && styles.dim]}>
      <Icon name={icon} size={18} weight="semibold" tintColor={theme.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  switcher: {
    flexDirection: 'row',
    padding: 2,
    alignSelf: 'center',
    borderRadius: 15,
    backgroundColor: 'rgba(24,24,27,0.84)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  switchOption: {
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 46,
    minHeight: 44,
    paddingHorizontal: 4,
    gap: 1,
    borderRadius: 12,
  },
  selectedOption: { backgroundColor: '#fff' },
  switchLabel: { fontSize: 11, fontWeight: '600' },
  commandButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: { opacity: 0.35 },
});
