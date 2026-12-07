import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Opacity, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type TranscriptMode = 'captions' | 'cut';

const MODES = [
  { key: 'captions', label: 'Captions', icon: 'captions.bubble' },
  { key: 'cut', label: 'Cut video', icon: 'scissors' },
] as const;

type ToolProps = {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
};

/** The editor's icon-over-label tools and its two labeled transcript tabs. */
export function TranscriptTool({
  icon,
  label,
  onPress,
  disabled = false,
  selected,
  accessibilityLabel = label,
  accessibilityHint,
  testID,
  tab,
}: ToolProps & { tab?: boolean }) {
  const theme = useTheme();
  const color = selected ? theme.background : theme.text;
  return (
    <Pressable
      accessibilityRole={tab ? 'tab' : 'button'}
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.tool,
        tab && styles.tab,
        selected && { backgroundColor: theme.text },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <Icon name={icon} size={tab ? 17 : 20} weight="medium" tintColor={color} />
      <ThemedText
        type={tab ? 'subheadlineEmphasized' : 'caption1'}
        style={[styles.label, { color }]}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

export function TranscriptModeSwitch({
  mode,
  onChange,
  disabled = false,
}: {
  mode: TranscriptMode;
  onChange: (mode: TranscriptMode) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      style={[styles.switcher, { backgroundColor: theme.backgroundElement }]}>
      {MODES.map((option) => (
        <TranscriptTool
          key={option.key}
          tab
          icon={option.icon}
          label={option.label}
          onPress={() => {
            if (mode !== option.key) onChange(option.key);
          }}
          disabled={disabled}
          selected={mode === option.key}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  switcher: {
    flexDirection: 'row',
    padding: Spacing.half,
    borderRadius: Radius.button,
  },
  tool: {
    flex: 1,
    minWidth: 44,
    minHeight: Platform.OS === 'android' ? 48 : 44,
    alignItems: 'center',
    alignSelf: 'stretch',
    justifyContent: 'flex-start',
    gap: Spacing.half,
    paddingHorizontal: Spacing.one,
    paddingVertical: Spacing.one,
    borderRadius: Radius.row,
  },
  tab: { flexDirection: 'row', justifyContent: 'center', gap: Spacing.two },
  label: { flexShrink: 1, textAlign: 'center' },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
