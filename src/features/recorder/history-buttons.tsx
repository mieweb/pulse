import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { Opacity } from '@/constants/theme';

/** Each arrow's touch target: Android's 48 dp minimum, Apple's 44 pt. */
const TARGET = Platform.OS === 'android' ? 48 : 44;

export function HistoryButtons({
  canUndo,
  canRedo,
  disabled,
  onUndo,
  onRedo,
}: {
  canUndo: boolean;
  canRedo: boolean;
  disabled: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  return (
    // Reserve the two targets so Undo stays under the thumb when Redo appears.
    <View style={styles.slot} pointerEvents="box-none">
      {/* Disabled as a whole (while a take records or saves), the pill dims like the + opposite;
          a single unavailable action dims only its glyph. Not collapsable: otherwise Android's
          renderer keeps Undo inside the pill only while the pill is dimmed (opacity below 1) and
          draws it from the pill's parent otherwise, so each change moved Undo. A take's save and
          a fast Undo, Redo or Close change it within a frame or two, and the move crashed
          (`addViewAt ... already has a parent`). */}
      <View collapsable={false} style={[styles.pill, disabled && styles.disabled]}>
        <Pressable
          onPress={onUndo}
          disabled={disabled || !canUndo}
          accessibilityRole="button"
          accessibilityLabel="Undo"
          accessibilityState={{ disabled: disabled || !canUndo }}
          testID="recorder.undo"
          style={({ pressed }) => [
            styles.target,
            disabled ? null : !canUndo ? styles.disabled : pressed && styles.pressed,
          ]}>
          <Icon name="arrow.uturn.backward" size={22} weight="semibold" tintColor="#fff" />
        </Pressable>
        {canRedo && (
          <>
            <View style={styles.divider} />
            <Pressable
              onPress={onRedo}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel="Redo"
              accessibilityState={{ disabled }}
              testID="recorder.redo"
              style={({ pressed }) => [styles.target, !disabled && pressed && styles.pressed]}>
              <Icon name="arrow.uturn.forward" size={22} weight="semibold" tintColor="#fff" />
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { width: 2 * TARGET + 1, alignItems: 'flex-start' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(18,18,18,0.64)',
    borderRadius: TARGET / 2,
  },
  target: { width: TARGET, height: TARGET, justifyContent: 'center', alignItems: 'center' },
  divider: { width: 1, height: 28, backgroundColor: '#c7c7cc' },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
