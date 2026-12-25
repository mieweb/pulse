import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { GlassPill } from '@/components/glass-pill';
import { useTextSizeKey } from '@/hooks/use-text-size-key';
import { Opacity } from '@/constants/theme';
import { haptics } from '@/utils/haptics';

/**
 * A selectable lens, expressed as a zoom factor on the (possibly multi-camera) device.
 * VisionCamera switches the underlying physical lens automatically as the zoom factor crosses
 * the device's `zoomLensSwitchFactors`, so "0.5x / 1x / Tele" are just zoom presets.
 */
export type LensPreset = { label: string; zoom: number };

/** The label of the neutral 1x lens — the default selection and the reset target on flip. */
export const DEFAULT_LENS_LABEL = '1x';
const TARGET = Platform.OS === 'android' ? 48 : 44;

/** The bottom lens selector only appears on cameras with multiple zoom presets. */
export function LensSelector({
  presets,
  reservedPresetCount,
  selected,
  onSelect,
  disabled,
}: {
  presets: LensPreset[];
  reservedPresetCount: number;
  selected: string | undefined;
  onSelect: (preset: LensPreset) => void;
  disabled: boolean;
}) {
  const textSizeKey = useTextSizeKey();
  const active = selected ?? DEFAULT_LENS_LABEL;

  return (
    // Keep Mic and Flip in place when the front camera has no lens choices.
    <View
      style={[styles.slot, { width: Math.max(3, reservedPresetCount) * TARGET }]}
      pointerEvents="box-none">
      {presets.length >= 2 && (
        <View style={[styles.row, { width: presets.length * TARGET }]}>
          {/* A compact background under full-height targets. Hit slop cannot extend past a parent. */}
          <GlassPill style={styles.background} pointerEvents="none" />
          {presets.map((preset) => (
            <Pressable
              key={preset.label}
              onPress={() => {
                if (preset.label !== active) haptics.tap();
                onSelect(preset);
              }}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={`Lens ${preset.label}`}
              accessibilityState={{ selected: preset.label === active, disabled }}
              style={({ pressed }) => [
                styles.target,
                disabled ? styles.disabled : pressed && styles.pressed,
              ]}>
              <View style={[styles.chip, preset.label === active && styles.chipActive]}>
                <Text
                  key={textSizeKey}
                  style={[styles.label, preset.label === active && styles.labelActive]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={1.3}>
                  {preset.label}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { flexShrink: 1, minHeight: TARGET, flexDirection: 'row', justifyContent: 'center' },
  row: { flexShrink: 1, flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap' },
  background: { position: 'absolute', left: 0, right: 0, top: 4, bottom: 4, borderRadius: 20 },
  // Four lenses on a 360 dp Android phone fit at 44 × 48 dp. Grow back to 48 when possible.
  target: {
    width: 44,
    flexGrow: 1,
    maxWidth: TARGET,
    height: TARGET,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chip: {
    width: TARGET - 6,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipActive: { backgroundColor: '#fff' },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressed },
  label: { color: '#fff', fontSize: 12, fontWeight: '600' },
  labelActive: { color: '#000' },
});
