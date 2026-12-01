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
          a single unavailable action dims only its glyph. */}
      <View style={[styles.pill, disabled && styles.disabled]}>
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
          <Icon name="arrow.uturn.backward" size={22} weight="semibold" tintColor="#000" />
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
              <Icon name="arrow.uturn.forward" size={22} weight="semibold" tintColor="#000" />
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
    backgroundColor: '#fff',
    borderRadius: TARGET / 2,
  },
  target: { width: TARGET, height: TARGET, justifyContent: 'center', alignItems: 'center' },
  divider: { width: 1, height: 28, backgroundColor: '#c7c7cc' },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
