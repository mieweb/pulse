import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { I18nManager, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import Animated, { useAnimatedProps, useAnimatedStyle } from 'react-native-reanimated';

import { jumpActions } from './full-screen-jumps';
import {
  beatBreakOffsets,
  clamp,
  clipIndexAt,
  formatTime,
  snapPlayhead,
  type TimelineLayout,
} from './timeline-geometry';
import type { PreviewTransport } from './use-preview-transport';

const radius = 7;
const tickWidth = 4;

/** A tap or drag seeks the same timeline as Cards and Tracks, including magnetic cuts. */
export function FullScreenScrubber({
  ctl,
  values: { timeMs },
  layout,
  targets,
  disabled,
  canAct,
  onScrub,
  onJump,
  scrubberGestureExclusion,
}: {
  ctl: Pick<PreviewTransport['ctl'], 'beginPreviewScrub' | 'endPreviewScrub'>;
  values: Pick<PreviewTransport['values'], 'timeMs'>;
  layout: TimelineLayout;
  targets: readonly number[];
  disabled: boolean;
  canAct?: () => boolean;
  onScrub: () => void;
  onJump: (name: string) => void;
  scrubberGestureExclusion?: ReactNode;
}) {
  const [width, setWidth] = useState(0);
  const dragging = useRef(false);
  const { starts, totalMs: duration } = layout;
  const usable = width - 2 * radius;
  const breaks = beatBreakOffsets(layout, usable);
  const enabled = !disabled && duration > 0 && usable > 0;
  const canSeek = () => enabled && (canAct?.() ?? true);
  const progress = useAnimatedStyle(() => ({
    width: Math.max(0, usable) * clamp(timeMs.get() / Math.max(1, duration), 0, 1),
  }));
  const value = useAnimatedProps(() => {
    const ms = timeMs.get();
    const beat =
      starts.length > 1 ? `, Beat ${clipIndexAt(starts, ms) + 1} of ${starts.length}` : '';
    return { accessibilityValue: { text: `${formatTime(ms)} / ${formatTime(duration)}${beat}` } };
  });

  const position = (event: GestureResponderEvent) => {
    const x = event.nativeEvent.locationX;
    const offset = (I18nManager.isRTL ? width - x : x) - radius;
    const scale = usable / duration;
    return snapPlayhead(clamp(offset / scale, 0, duration), scale, targets);
  };
  const finish = useCallback(
    (ms?: number) => {
      if (!dragging.current) return;
      dragging.current = false;
      // Opening a reply already paused the player and chose its return time.
      if (!canAct || canAct()) ctl.endPreviewScrub(ms ?? timeMs.get());
    },
    [canAct, ctl, timeMs],
  );
  useEffect(() => () => finish(), [finish]);

  return (
    <Animated.View
      testID="editor.fullScreenScrubber"
      style={styles.target}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Playback position"
      accessibilityState={{ disabled: !enabled }}
      animatedProps={value}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }, ...jumpActions]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (!canSeek() || dragging.current) return;
        if (actionName !== 'increment' && actionName !== 'decrement') return onJump(actionName);
        onScrub();
        const step = actionName === 'increment' ? 1000 : -1000;
        const ms = clamp(timeMs.get() + step, 0, duration);
        ctl.beginPreviewScrub();
        ctl.endPreviewScrub(ms);
      }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      onStartShouldSetResponder={canSeek}
      onResponderGrant={(event) => {
        if (!canSeek()) return;
        dragging.current = true;
        onScrub();
        ctl.beginPreviewScrub();
        timeMs.set(position(event));
      }}
      onResponderMove={(event) => {
        if (dragging.current && canSeek()) timeMs.set(position(event));
      }}
      onResponderRelease={(event) => finish(enabled ? position(event) : undefined)}
      onResponderTerminate={() => finish()}>
      {enabled && scrubberGestureExclusion}
      <View pointerEvents="none" style={styles.track}>
        {breaks.map((x, i) => (
          <View key={i} style={[styles.tick, { start: x - tickWidth / 2 }]} />
        ))}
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
  tick: {
    position: 'absolute',
    top: -7,
    width: tickWidth,
    height: 18,
    borderRadius: tickWidth / 2,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.65)',
    backgroundColor: '#fff',
  },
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
