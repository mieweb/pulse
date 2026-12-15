import { Pressable, StyleSheet, View, type ViewProps } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import type { EditorView } from '@/db/settings';
import { CalloutAnchor } from '@/features/tips/tip-callout';
import { RIBBON_HELP, type RibbonHelpId } from '@/features/tips/tips';
import { useTheme } from '@/hooks/use-theme';
import { haptics } from '@/utils/haptics';

type RibbonHelp = {
  open: RibbonHelpId | null;
  show: (id: RibbonHelpId) => void;
  dismiss: () => void;
};

/** A tap performs the command. A long press or the assistive action explains it. */
export function RibbonButton({
  id,
  active,
  onPress,
  help,
  testID,
}: {
  id: RibbonHelpId;
  active: boolean;
  onPress: () => void;
  help: RibbonHelp;
  testID: string;
}) {
  const theme = useTheme();
  const tip = RIBBON_HELP[id];
  const isSnap = id === 'snap';
  const showHelp = () => {
    haptics.tap();
    help.show(id);
  };
  return (
    <Pressable
      testID={testID}
      accessibilityRole={isSnap ? 'switch' : 'tab'}
      accessibilityLabel={isSnap ? 'Snap to transitions' : `${tip.title} view`}
      accessibilityHint={tip.message}
      accessibilityState={isSnap ? { checked: active } : { selected: active }}
      accessibilityActions={[{ name: 'showHelp', label: 'Show help' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'showHelp') showHelp();
      }}
      onPress={() => {
        help.dismiss();
        onPress();
      }}
      onLongPress={showHelp}
      style={styles.ribbonTarget}>
      <View
        style={[
          isSnap ? styles.snapIcon : styles.tabIcon,
          { backgroundColor: active ? theme.text : theme.backgroundElement },
        ]}>
        <Icon
          name={tip.symbol}
          size={isSnap ? 20 : 16}
          weight="semibold"
          tintColor={active ? theme.background : theme.text}
        />
      </View>
      {help.open === id && <CalloutAnchor id={id} shown onDismiss={help.dismiss} />}
    </Pressable>
  );
}

/** Two presentations of the same timeline. The stored view keys predate the display names. */
export function ViewSwitcher({
  view,
  onChange,
  help,
}: {
  view: EditorView;
  onChange: (view: EditorView) => void;
  help: RibbonHelp;
}) {
  const theme = useTheme();
  return (
    <View style={styles.switcher} accessibilityRole="tablist">
      <View
        pointerEvents="none"
        style={[styles.switcherFill, { backgroundColor: theme.backgroundElement }]}
      />
      {(['clips', 'timeline'] as const).map((key) => (
        <RibbonButton
          key={key}
          id={key === 'clips' ? 'cards' : 'tracks'}
          testID={`editor.view.${key}`}
          active={view === key}
          help={help}
          onPress={() => {
            if (view === key) return;
            haptics.tap();
            onChange(key);
          }}
        />
      ))}
    </View>
  );
}

/** A full touch target for an editor command, dimmed while pressed or disabled. */
export function CommandButton({
  icon,
  label,
  onLayout,
  onPress,
  onLongPress,
  accessibilityHint,
  tintColor,
  size = 18,
  disabled,
  testID,
}: {
  icon: IconName;
  label: string;
  onLayout?: ViewProps['onLayout'];
  onPress: () => void;
  onLongPress?: () => void;
  accessibilityHint?: string;
  tintColor?: string;
  size?: number;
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
      onLayout={onLayout}
      testID={testID}
      style={({ pressed }) => [styles.commandButton, (disabled || pressed) && styles.dim]}>
      <Icon name={icon} size={size} weight="semibold" tintColor={tintColor ?? theme.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  switcher: { flexDirection: 'row' },
  switcherFill: { position: 'absolute', start: 0, end: 0, top: 6, bottom: 6, borderRadius: 16 },
  ribbonTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  tabIcon: {
    width: 40,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  snapIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  commandButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: { opacity: 0.35 },
});
