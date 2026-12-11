import { useEffect } from 'react';
import { StyleSheet, type AccessibilityActionEvent } from 'react-native';
import { GestureDetector, type ComposedGesture } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { Accent, Opacity } from '@/constants/theme';
import { EaseOut, EaseOutCss } from '@/constants/motion';
import { RECORD_BUTTON_SIZE } from '@/features/recorder/track-metrics';
import recorderStyle from './recorder-style.json';

const INNER_SIZE = recorderStyle.discSize;
/** Touch-down squeeze of the inner disc, so the button answers the finger before tap or hold
 *  has been decided. */
const PRESS_SCALE = 0.92;
const PRESS_MS = 100;
/** Recording: the 60 pt disc becomes a 30 pt rounded square (radius 16 at full size renders 8
 *  at half size). One fixed-size view scaled, so the morph never changes layout. */
const RECORDING_SCALE = recorderStyle.recordingScale;
const RECORDING_RADIUS = recorderStyle.recordingRadius;
const MORPH_MS = 180;
/** Hold-to-record: the ring grows and the disc shrinks; release settles a little faster. */
const HOLD_RING_SCALE = recorderStyle.holdRingScale;
const HOLD_INNER_SCALE = recorderStyle.holdDiscScale;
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

/**
 * The record button as a screen reader has it: one Start/Stop button whose activation (VoiceOver's
 * or TalkBack's double tap, which never reaches the gesture recognizers) calls `onActivate`, only
 * while the button's gestures are enabled (`enabled`), and is shown dimmed otherwise.
 */
export function recordButtonA11y({
  isRecording,
  enabled,
  onActivate,
}: {
  isRecording: boolean;
  enabled: boolean;
  onActivate: () => void;
}) {
  return {
    accessible: true,
    accessibilityRole: 'button' as const,
    accessibilityLabel: isRecording ? 'Stop recording' : 'Start recording',
    accessibilityState: { disabled: !enabled },
    accessibilityActions: [{ name: 'activate' as const }],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'activate' && enabled) onActivate();
    },
  };
}

/**
 * The record button — render and press / hold / recording feedback only. All touch handling
 * (tap-to-toggle, hold-to-record, drag-zoom) lives in the composed gesture from
 * useRecorderGestures. The animations are feedback: recording starts and stops on the gesture,
 * never waiting for them. A screen reader's activation goes to `onToggle` instead, as the tap
 * does (see `recordButtonA11y`).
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
  onToggle,
  testID,
}: {
  gesture: ComposedGesture;
  holdActive: SharedValue<boolean>;
  pressed: SharedValue<boolean>;
  /** What the button shows, flipped by the gestures on the UI thread (see recorder.tsx). */
  recordingShown: SharedValue<boolean>;
  /** The take as the recorder has it; the button follows it whenever it changes. */
  isRecording: boolean;
  cameraReady: boolean;
  dragging: boolean;
  /** Whether the button's gestures are enabled; a screen reader's activation follows it. */
  enabled: boolean;
  /** The tap's toggle (start, or stop the take), for a screen reader's activation. */
  onToggle: () => void;
  /** For UI automation: start and stop are the same control. */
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
    const scale =
      (1 - (1 - PRESS_SCALE) * press.get()) *
      (1 - (1 - HOLD_INNER_SCALE) * hold.get()) *
      (1 - (1 - RECORDING_SCALE) * r);
    return {
      borderRadius: INNER_SIZE / 2 - (INNER_SIZE / 2 - RECORDING_RADIUS) * r,
      transform: [{ scale }],
    };
  });

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        {...recordButtonA11y({
          isRecording,
          enabled,
          // As the tap does: the button flips at once, then the recorder acts and sets it.
          onActivate: () => {
            recordingShown.set(!recordingShown.get());
            onToggle();
          },
        })}
        testID={testID}
        style={[CONTROLS_FADE, { opacity: dragging ? 0 : cameraReady ? 1 : Opacity.disabled }]}>
        <Animated.View style={[styles.recordOuter, ringStyle]}>
          <Animated.View style={[styles.recordInner, innerStyle]} />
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
    borderWidth: recorderStyle.ringWidth,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordInner: {
    width: INNER_SIZE,
    height: INNER_SIZE,
    borderRadius: INNER_SIZE / 2,
    backgroundColor: Accent,
  },
});
