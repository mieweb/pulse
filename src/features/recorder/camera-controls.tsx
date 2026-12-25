import type { SymbolViewProps } from 'expo-symbols';
import type { ReactNode } from 'react';
import { Icon } from '@/components/icon';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { GlassPill } from '@/components/glass-pill';
import { useTextSizeKey } from '@/hooks/use-text-size-key';
import { Accent, Opacity, Spacing } from '@/constants/theme';
import { haptics } from '@/utils/haptics';
import { CONTROLS_FADE } from './record-button';
import type { StabilizationMode } from './use-recorder';

const STABILIZATION_LABELS: Record<StabilizationMode, string> = {
  off: 'Off',
  standard: 'On',
  cinematic: 'High',
  auto: 'Auto',
};

// One constant glyph anchors the four states as a single cycling setting (like torch/mic);
// state is carried by tint + caption. 'gyroscope' has no .slash variant, so Off dims the glyph.
const STABILIZATION_ICON: SymbolViewProps['name'] = 'gyroscope';

/** Keep the two most common settings on either side of the lens selector. */
export function FlipCameraButton({ disabled, onFlip }: { disabled: boolean; onFlip: () => void }) {
  return (
    <ControlButton
      icon="arrow.triangle.2.circlepath.camera"
      label="Flip camera"
      testID="recorder.flip"
      disabled={disabled}
      onPress={onFlip}
    />
  );
}

export function MicrophoneButton({
  muted,
  callActive,
  screenTake,
  disabled,
  onToggleMute,
}: {
  muted: boolean;
  callActive: boolean;
  screenTake: boolean;
  disabled: boolean;
  onToggleMute: () => void;
}) {
  const off = muted || callActive || screenTake;
  return (
    <ControlButton
      icon={off ? 'mic.slash.fill' : 'mic.fill'}
      label={
        callActive
          ? 'Microphone unavailable during a call'
          : screenTake
            ? 'Microphone off'
            : muted
              ? 'Unmute recording audio'
              : 'Mute recording audio'
      }
      testID="recorder.mic"
      hint={screenTake ? 'The microphone is used by the screen recording' : undefined}
      tint={off ? Accent : '#fff'}
      disabled={disabled || callActive || screenTake}
      onPress={onToggleMute}
    />
  );
}

/** The rear camera's less frequent settings. Only the flash can change during a take. */
export function CameraTools({
  hasTorch,
  torch,
  stabilization,
  recording,
  onToggleTorch,
  onCycleStabilization,
}: {
  hasTorch: boolean;
  torch: boolean;
  stabilization: StabilizationMode;
  recording: boolean;
  onToggleTorch: () => void;
  onCycleStabilization: () => void;
}) {
  return (
    <View style={styles.rail} pointerEvents="box-none">
      {hasTorch && (
        <ControlButton
          icon={torch ? 'bolt.fill' : 'bolt.slash.fill'}
          label={torch ? 'Turn off flash' : 'Turn on flash'}
          tint={torch ? Accent : '#fff'}
          onPress={onToggleTorch}
        />
      )}
      <ControlButton
        icon={STABILIZATION_ICON}
        label={`Stabilization: ${STABILIZATION_LABELS[stabilization]}`}
        caption={STABILIZATION_LABELS[stabilization]}
        tint={stabilization === 'off' ? '#fff' : Accent}
        dimmed={stabilization === 'off'}
        disabled={recording}
        onPress={onCycleStabilization}
      />
    </View>
  );
}

function ControlButton({
  testID,
  icon,
  label,
  hint,
  onPress,
  tint = '#fff',
  caption,
  dimmed = false,
  disabled = false,
}: {
  testID?: string;
  icon: SymbolViewProps['name'];
  label: string;
  /** Why it's locked, when that isn't obvious. */
  hint?: string;
  onPress: () => void;
  tint?: string;
  caption?: string;
  // Fades only the glyph (not the pill) — "this feature, disabled" without reading as an inert button.
  dimmed?: boolean;
  disabled?: boolean;
}) {
  const textSizeKey = useTextSizeKey();
  return (
    <Pressable
      testID={testID}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      style={styles.wrap}>
      {({ pressed }) => (
        <>
          {/* Red needs a darker backdrop than white over a bright viewfinder. */}
          <GlassPill
            style={styles.button}
            tintColor={tint === Accent ? 'rgba(0,0,0,0.8)' : 'rgba(18,18,18,0.64)'}>
            <Dim disabled={disabled} pressed={pressed}>
              <Icon
                name={icon}
                size={24}
                weight="medium"
                tintColor={tint}
                style={dimmed ? styles.dimmedIcon : undefined}
              />
            </Dim>
          </GlassPill>
          {caption && (
            <Dim disabled={disabled} pressed={pressed}>
              <Text
                key={textSizeKey}
                style={[styles.caption, { color: tint }]}
                maxFontSizeMultiplier={1.3}>
                {caption}
              </Text>
            </Dim>
          )}
        </>
      )}
    </Pressable>
  );
}

/**
 * Press and disabled dimming for what's INSIDE a glass pill (and the caption under it), never the
 * pill: a partly transparent ancestor makes iOS draw the glass flat, and it can stay that way. The
 * disabled dim fades with the record controls (a recording locks most of the rail as it starts); the press
 * dim answers the finger at once.
 */
function Dim({
  disabled,
  pressed,
  children,
}: {
  disabled: boolean;
  pressed: boolean;
  children: ReactNode;
}) {
  return (
    <Animated.View style={[CONTROLS_FADE, { opacity: disabled ? Opacity.disabled : 1 }]}>
      {/* Not collapsable, like the ✕'s glyph wrapper (close-button.tsx): a press only changes its
          opacity instead of moving the glyph into a new native parent. */}
      <View collapsable={false} style={pressed && styles.pressed}>
        {children}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Expanded from the recorder's lower Tools control, above its command row.
  rail: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: Spacing.three,
    alignItems: 'flex-start',
  },
  wrap: { alignItems: 'center', gap: 2 },
  button: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 22,
  },
  // Over live video: the shadow keeps the caption readable on a bright scene.
  caption: {
    fontSize: 11,
    fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 2,
    textShadowOffset: { width: 0, height: 1 },
  },
  // Distinct from the disabled treatment, which dims the caption too.
  dimmedIcon: { opacity: 0.45 },
  pressed: { opacity: Opacity.pressed },
});
