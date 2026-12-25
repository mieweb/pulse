import { Icon, type IconName } from '@/components/icon';
import { ProgressRing } from '@/components/progress-ring';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';

import { Opacity } from '@/constants/theme';
import { BatchCount } from './batch-count';
import { CONTROLS_FADE } from './record-button';

/** A recorder action alongside the shutter. Imports can show their progress in the button. */
export function RecorderRoundButton({
  onPress,
  disabled,
  expanded,
  busy = false,
  progress = null,
  label,
  icon,
  testID,
  progressText,
  progressCount,
}: {
  onPress: () => void;
  disabled: boolean;
  expanded?: boolean;
  busy?: boolean;
  progress?: number | null;
  /** Screen-reader label. */
  label: string;
  icon: IconName;
  testID?: string;
  /** What it's busy with, read with the progress ("Adding 2 of 5"). */
  progressText?: string;
  /** Shown beside the ring during a batch ("2/5"). */
  progressCount?: string;
}) {
  const ring = busy ? progress : null;
  // Busy isn't disabled: it can't be pressed again, but the spinner (or the ring) stays at full
  // strength so it reads as working, not unavailable. The disabled dim fades with the record
  // controls (it comes on as a recording starts); the press dim answers the finger at once.
  return (
    <Animated.View style={[CONTROLS_FADE, { opacity: disabled ? Opacity.disabled : 1 }]}>
      <Pressable
        onPress={onPress}
        testID={testID}
        disabled={disabled || busy}
        hitSlop={2}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ busy, expanded, disabled: disabled || busy }}
        accessibilityValue={
          ring != null
            ? { min: 0, max: 100, now: Math.round(ring * 100), text: progressText }
            : undefined
        }
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
        {ring != null ? (
          <ProgressRing progress={ring} color="#fff" trackColor="rgba(255,255,255,0.22)" />
        ) : busy ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Icon name={icon} size={24} weight="medium" tintColor="#fff" />
        )}
        {busy && progressCount ? (
          <BatchCount text={progressCount} color="#fff" background="#000" />
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(18,18,18,0.64)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: Opacity.pressed },
});
