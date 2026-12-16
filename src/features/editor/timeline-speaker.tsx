import { Platform, StyleSheet, View } from 'react-native';
import Animated, { type DerivedValue, useAnimatedStyle } from 'react-native-reanimated';

import { Icon } from '@/components/icon';
import { SPEAKER_WIDTH } from './track-audio';

/** The strip handles touch taps so dragging over a speaker still scrubs. Expose the same
 * action directly to assistive technology, separate from opening the clip or take. */
export function TimelineSpeaker({
  width,
  muted,
  label,
  testID,
  disabled,
  onToggle,
}: {
  width: DerivedValue<number>;
  muted: boolean;
  label: string;
  testID: string;
  disabled: boolean;
  onToggle: () => void;
}) {
  // Shrink just the glyph at low zoom. The whole available touch target stays active.
  const fit = useAnimatedStyle(() => ({
    transform: [{ scale: Math.min(1, width.get() / 22) }],
  }));
  const activate = disabled ? undefined : onToggle;
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={`${muted ? 'Unmute' : 'Mute'} ${label}`}
      accessibilityState={{ disabled, selected: muted }}
      onAccessibilityTap={activate}
      accessibilityActions={Platform.OS === 'android' ? [{ name: 'activate' }] : undefined}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'activate') activate?.();
      }}
      testID={testID}
      style={styles.target}>
      <Animated.View style={[styles.icon, muted && styles.muted, fit]}>
        <Icon
          name={muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
          size={14}
          tintColor="#fff"
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  target: {
    width: SPEAKER_WIDTH,
    maxWidth: '100%',
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  muted: { backgroundColor: 'rgba(0,0,0,0.82)' },
});
