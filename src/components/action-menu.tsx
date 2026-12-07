import type { SymbolViewProps } from 'expo-symbols';
import { Fragment } from 'react';
import { Icon } from '@/components/icon';
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { FloatShadow, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** On-screen rect of the control the menu points at (from `measureInWindow`). */
export type Anchor = { x: number; y: number; width: number; height: number };

export type MenuAction = {
  key: string;
  label: string;
  icon: SymbolViewProps['name'];
  /** Renders the row in the accent (red) tint for irreversible actions. */
  destructive?: boolean;
  /** A mutually exclusive choice; omitted for ordinary menu actions. */
  selected?: boolean;
  /** Visually separates this action from the preceding section. */
  separatorBefore?: boolean;
  onPress: () => void;
};

type ActionMenuProps = {
  visible: boolean;
  /** The control the menu anchors to; its right edge aligns to the anchor's right edge. */
  anchor: Anchor | null;
  actions: MenuAction[];
  onClose: () => void;
};

const MENU_WIDTH = 220;
const GAP = Spacing.one;
/** Approximate row height — used only to decide whether the menu opens up or down. */
const EST_ROW_HEIGHT = 48;
const SECTION_DIVIDER_HEIGHT = Spacing.one;

/**
 * A popover menu anchored to a control (e.g. a ⋯ button) rather than a bottom sheet. Pops
 * below the anchor, or above it when there isn't room. Generic by design: callers pass a
 * list of {@link MenuAction}s, so new options are added by extending that array.
 */
export function ActionMenu({ visible, anchor, actions, onClose }: ActionMenuProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: screenW, height: screenH } = useWindowDimensions();

  if (!anchor) return null;

  const dividerCount = actions.filter((action, i) => i > 0 && action.separatorBefore).length;
  const estHeight =
    actions.length * EST_ROW_HEIGHT + dividerCount * SECTION_DIVIDER_HEIGHT + Spacing.two;
  const openUp = anchor.y + anchor.height + GAP + estHeight > screenH - insets.bottom;
  const top = openUp
    ? Math.max(insets.top, anchor.y - GAP - estHeight)
    : anchor.y + anchor.height + GAP;
  // Pin the menu's right edge to the anchor's right edge, kept on-screen.
  const right = Math.max(insets.right + Spacing.two, screenW - (anchor.x + anchor.width));

  return (
    // The card animates itself (`MENU_ENTERING`); a Modal fade would only fade it in place.
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <View style={StyleSheet.absoluteFill}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
        />
        {/* A sibling of the backdrop, so its accessible rows stay individually reachable. */}
        <View style={[styles.menu, { top, right, width: MENU_WIDTH }]}>
          {/* `cardRaised`: white in light, and in dark one gray above the cards it floats over —
              the card fill itself left the menu indistinguishable from the card under it. */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.cardRaised,
                transformOrigin: openUp ? 'bottom right' : 'top right',
              },
            ]}>
            {actions.map((action, i) => {
              const tint = action.destructive ? theme.accent : theme.text;
              const divider = i > 0 && action.separatorBefore;
              return (
                <Fragment key={action.key}>
                  {divider && (
                    <View
                      accessible={false}
                      importantForAccessibility="no"
                      pointerEvents="none"
                      style={{ height: SECTION_DIVIDER_HEIGHT, backgroundColor: theme.border }}
                    />
                  )}
                  <Pressable
                    onPress={action.onPress}
                    accessibilityRole={action.selected === undefined ? 'button' : 'radio'}
                    accessibilityLabel={action.label}
                    accessibilityState={
                      action.selected === undefined ? undefined : { checked: action.selected }
                    }
                    style={({ pressed }) => [
                      styles.row,
                      i > 0 &&
                        !divider && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: theme.border,
                        },
                      pressed && { backgroundColor: theme.cardRaisedPressed },
                    ]}>
                    <ThemedText type="body" style={{ color: tint, flexShrink: 1 }}>
                      {action.label}
                    </ThemedText>
                    <Icon
                      name={action.selected ? 'checkmark' : action.icon}
                      size={18}
                      tintColor={tint}
                      scalesWithText
                    />
                  </Pressable>
                </Fragment>
              );
            })}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  menu: {
    position: 'absolute',
  },
  card: {
    borderRadius: Spacing.three,
    borderCurve: 'continuous',
    overflow: 'hidden',
    ...FloatShadow,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
  },
});
