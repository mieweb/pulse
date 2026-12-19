import { useEffect } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent } from 'react-native';
import { GestureDetector, type ComposedGesture } from 'react-native-gesture-handler';
import Animated, {
  interpolateColor,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { Icon } from '@/components/icon';
import { Accent, Opacity } from '@/constants/theme';
import { EaseOut, EaseOutCss } from '@/constants/motion';
import { RECORD_BUTTON_SIZE } from '@/features/recorder/track-metrics';
import recorderStyle from './recorder-style.json';

const RING_WIDTH = 3;
const INNER_SIZE = RECORD_BUTTON_SIZE - 2 * (RING_WIDTH + 4);
/** Touch-down squeeze of the inner disc, so the button answers the finger before tap or hold
 *  has been decided. */
const PRESS_SCALE = 0.92;
const PRESS_MS = 100;
/** The hands-free stop square morphs without changing the shutter's touch target. */
const RECORDING_SCALE = recorderStyle.recordingScale;
const RECORDING_RADIUS = recorderStyle.recordingRadius;
const MORPH_MS = 180;
/** Hold-to-record: the ring grows; release settles a little faster. */
const HOLD_RING_SCALE = recorderStyle.holdRingScale;
const HOLD_IN_MS = 150;
const HOLD_OUT_MS = 120;

/**
 * The record controls fade out while a clip is dragged (the trash takes their place) and back
 * when it's dropped — one timing for every piece that fades, so they leave and return together
 * (the lens pill steps instead, being glass: see recorder.tsx). The disabled dim a recording puts
 * on the rail's locked controls and the +, and a drag on the lens chips, uses it too. EaseOut as a CSS timing function, so a React
 * state flip animates without a shared value per control.
 * Opacity only, so it should run under Reduce Motion too, and it does: Reanimated's CSS
 * transitions have no Reduce Motion switch. Never on a glass view's ancestor: a partly
 * transparent parent draws the glass flat (see `Opacity`).
 */
export const CONTROLS_FADE = {
  transitionProperty: 'opacity',
  transitionDuration: 150,
  transitionTimingFunction: EaseOutCss,
} as const;

type ShutterActions = {
  isRecording: boolean;
  enabled: boolean;
  onPhoto: () => void;
  onStart: () => void;
  onStop: () => void;
};

/** A screen reader's activation matches a tap. A custom action starts video without holding. */
export function recordButtonA11y({
  isRecording,
  enabled,
  onPhoto,
  onStart,
  onStop,
}: ShutterActions) {
  return {
    accessible: true,
    accessibilityRole: 'button' as const,
    accessibilityLabel: isRecording ? 'Stop recording' : 'Take a photo',
    accessibilityHint: isRecording
      ? undefined
      : 'Hold to record video or use the Record video action.',
    accessibilityState: { disabled: !enabled },
    accessibilityActions: isRecording
      ? [{ name: 'activate' }]
      : [{ name: 'activate' }, { name: 'recordVideo', label: 'Record video' }],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (!enabled) return;
      const action = event.nativeEvent.actionName;
      if (action === 'activate') {
        if (isRecording) onStop();
        else onPhoto();
      } else if (action === 'recordVideo' && !isRecording) onStart();
    },
  };
}

/**
 * All touch handling lives in useRecorderGestures. A held take shows a red disc until
 * release. A hands-free take shows a red square to indicate that tapping stops it.
 */
export function RecordButton({
  gesture,
  holdActive,
  pressed,
  recordingShown,
  isRecording,
  cameraReady,
  dragging,
  enabled,
  onPhoto,
  onStart,
  onStop,
  testID,
}: ShutterActions & {
  gesture: ComposedGesture;
  holdActive: SharedValue<boolean>;
  pressed: SharedValue<boolean>;
  /** What the button shows, flipped by the gestures on the UI thread (see recorder.tsx). */
  recordingShown: SharedValue<boolean>;
  cameraReady: boolean;
  dragging: boolean;
  testID?: string;
}) {
  // Each state animates its own 0→1 progress and the styles multiply them, so a press, a hold
  // and the recording morph can overlap without one transform cancelling another.
  const press = useSharedValue(0);
  const hold = useSharedValue(0);
  const recording = useSharedValue(isRecording ? 1 : 0);
  useAnimatedReaction(
    () => pressed.get(),
    (down, prev) => {
      if (down !== prev)
        press.set(withTiming(down ? 1 : 0, { duration: PRESS_MS, easing: EaseOut }));
    },
  );
  useAnimatedReaction(
    () => holdActive.get(),
    (active, prev) => {
      if (active === prev) return;
      hold.set(
        withTiming(active ? 1 : 0, {
          duration: active ? HOLD_IN_MS : HOLD_OUT_MS,
          easing: EaseOut,
        }),
      );
    },
  );
  useEffect(() => {
    recordingShown.set(isRecording);
  }, [isRecording, recordingShown]);
  useAnimatedReaction(
    () => recordingShown.get(),
    (on, prev) => {
      if (on !== prev)
        recording.set(withTiming(on ? 1 : 0, { duration: MORPH_MS, easing: EaseOut }));
    },
  );

  const ringStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + (HOLD_RING_SCALE - 1) * hold.get() }],
  }));
  const innerStyle = useAnimatedStyle(() => {
    const r = recording.get();
    const stop = r * (1 - hold.get());
    const scale = (1 - (1 - PRESS_SCALE) * press.get()) * (1 - (1 - RECORDING_SCALE) * stop);
    return {
      backgroundColor: interpolateColor(r, [0, 1], ['#fff', Accent]),
      borderRadius: INNER_SIZE / 2 - (INNER_SIZE / 2 - RECORDING_RADIUS) * stop,
      transform: [{ scale }],
    };
  });
  const cameraStyle = useAnimatedStyle(() => ({ opacity: 1 - recording.get() }));

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        {...recordButtonA11y({ isRecording, enabled, onPhoto, onStart, onStop })}
        testID={testID}
        style={[
          CONTROLS_FADE,
          { opacity: dragging ? 0 : cameraReady && enabled ? 1 : Opacity.disabled },
        ]}>
        <Animated.View style={[styles.recordOuter, ringStyle]}>
          <Animated.View style={[styles.recordInner, innerStyle]}>
            <Animated.View style={[styles.camera, cameraStyle]} pointerEvents="none">
              <Icon name="camera.fill" size={26} tintColor="#111" />
              <View style={styles.lens} />
            </Animated.View>
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  recordOuter: {
    width: RECORD_BUTTON_SIZE,
    height: RECORD_BUTTON_SIZE,
    borderRadius: RECORD_BUTTON_SIZE / 2,
    borderWidth: RING_WIDTH,
    borderColor: '#fff',
    backgroundColor: 'rgba(0,0,0,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordInner: {
    width: INNER_SIZE,
    height: INNER_SIZE,
    borderRadius: INNER_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  camera: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  lens: {
    position: 'absolute',
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: Accent,
    transform: [{ translateY: 1 }],
  },
});
