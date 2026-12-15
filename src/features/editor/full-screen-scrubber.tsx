import { useEffect, useRef, useState } from 'react';
import { I18nManager, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import Animated, { useAnimatedProps, useAnimatedStyle } from 'react-native-reanimated';

import { clamp, formatTime, snapPlayhead } from './timeline-geometry';
import type { PreviewTransport } from './use-preview-transport';

const radius = 7;

/** A tap or drag seeks the same timeline as Cards and Tracks, including magnetic cuts. */
export function FullScreenScrubber({
  ctl,
  values: { timeMs },
  duration,
  targets,
  disabled,
}: Pick<PreviewTransport, 'ctl' | 'values'> & {
  duration: number;
  targets: readonly number[];
  disabled: boolean;
}) {
  const [width, setWidth] = useState(0);
  const dragging = useRef(false);
  const usable = width - 2 * radius;
  const enabled = !disabled && duration > 0 && usable > 0;
  const progress = useAnimatedStyle(() => ({
    width: Math.max(0, usable) * clamp(timeMs.get() / Math.max(1, duration), 0, 1),
  }));
  const value = useAnimatedProps(() => ({
    accessibilityValue: { text: `${formatTime(timeMs.get())} / ${formatTime(duration)}` },
  }));

  const position = (event: GestureResponderEvent) => {
    const x = event.nativeEvent.locationX;
    const offset = (I18nManager.isRTL ? width - x : x) - radius;
    const scale = usable / duration;
    return snapPlayhead(clamp(offset / scale, 0, duration), scale, targets);
  };
  const finish = (ms: number) => {
    if (!dragging.current) return;
    dragging.current = false;
    ctl.endPreviewScrub(ms);
  };
  useEffect(
    () => () => {
      if (dragging.current) {
        dragging.current = false;
        ctl.endPreviewScrub(timeMs.get());
      }
    },
    [ctl, timeMs],
  );

  return (
    <Animated.View
      testID="editor.fullScreenScrubber"
      style={styles.target}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Playback position"
      accessibilityState={{ disabled: !enabled }}
      animatedProps={value}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (!enabled || dragging.current) return;
        if (actionName !== 'increment' && actionName !== 'decrement') return;
        const step = actionName === 'increment' ? 1000 : -1000;
        const ms = clamp(timeMs.get() + step, 0, duration);
        ctl.beginPreviewScrub();
        ctl.endPreviewScrub(ms);
      }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      onStartShouldSetResponder={() => enabled}
      onResponderGrant={(event) => {
        dragging.current = true;
        ctl.beginPreviewScrub();
        timeMs.set(position(event));
      }}
      onResponderMove={(event) => {
        if (dragging.current && enabled) timeMs.set(position(event));
      }}
      onResponderRelease={(event) => finish(enabled ? position(event) : timeMs.get())}
      onResponderTerminate={() => finish(timeMs.get())}>
      <View pointerEvents="none" style={styles.track}>
        <Animated.View style={[styles.played, progress]}>
          <View style={styles.thumb} />
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  target: { height: 44, justifyContent: 'center', paddingHorizontal: radius },
  track: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)' },
  played: { height: 4, borderRadius: 2, backgroundColor: '#fff', justifyContent: 'center' },
  thumb: {
    position: 'absolute',
    end: -radius,
    width: 2 * radius,
    height: 2 * radius,
    borderRadius: radius,
    backgroundColor: '#fff',
  },
});
