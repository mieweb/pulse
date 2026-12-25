// The gestures dispatch through latest-callback refs written during render — the pattern the
// React-Compiler refs rule flags. Disabled for this file.
/* eslint-disable react-hooks/refs */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Gesture } from 'react-native-gesture-handler';
import {
  ReduceMotion,
  type SharedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { haptics } from '@/utils/haptics';

import { dragZoom } from './drag-zoom.gen';
import { RECORD_HOLD_MS, TOUCH_HOLD_MS } from './recording-hold';

/** Pinch scale is multiplicative and VisionCamera's `zoom` is an absolute factor, so the pinch
 * scale maps onto the factor. We raise the raw scale to this exponent (>1) to make the pinch a
 * touch more sensitive than the physically-exact 1:1 (scale 2 ⇒ 2× the zoom factor at 1.0). */
const PINCH_SENSITIVITY = 1.3;

export function useRecorderGestures({
  onPhoto,
  onStop,
  onHoldStart,
  onHoldEnd,
  onFocus,
  recordingShown,
  enabled,
  shutterEnabled,
  neutralZoom,
  minZoom,
  maxZoom,
}: {
  onPhoto: () => void;
  onStop: () => void;
  onHoldStart: () => void;
  onHoldEnd: () => void;
  onFocus: (x: number, y: number) => void;
  /** What the record button shows. The gestures flip it in the frame the finger decides, before
   * JS has acted; the recorder then sets it to what it actually did (see recorder.tsx). */
  recordingShown: SharedValue<boolean>;
  enabled: boolean;
  shutterEnabled: boolean;
  /** The default/neutral zoom factor (the 1x wide lens) — opening value and flip reset target. */
  neutralZoom: number;
  /** Device's minimum zoom factor (the widest lens; 1 on devices without an ultra-wide). */
  minZoom: number;
  /** Capped maximum zoom factor we allow (see recorder-style.json). */
  maxZoom: number;
}) {
  // VisionCamera reads the `zoom` prop as a Reanimated SharedValue directly, so the gesture
  // tracks zoom per-frame with no JS round-trip or quantization. The value is an absolute zoom
  // factor in [minZoom, maxZoom]; 1 is the neutral 1x lens.
  const zoomSv = useSharedValue(1);
  // The factor a lens chip is animating zoom to, -1 when none. The chip highlight reads this over
  // the live zoom while the ramp runs, so it moves with the tap and its haptic instead of 220 ms
  // later, and a 0.5x → Tele ramp doesn't light 1x on the way through.
  const chipTarget = useSharedValue(-1);
  const dragBase = useSharedValue(0);
  const pinchBase = useSharedValue(0);
  // Keep the intent at touch-down. If a take ends under the finger, a stop tap must not
  // turn into a photo, and a zoom drag must not start another recording.
  const recordingAtDown = useSharedValue(false);
  const holdActive = useSharedValue(false);
  // A finger is down on the record button and no hold has taken over yet — the button's
  // touch-down feedback (taps only act on release, so this is the only immediate response).
  const pressed = useSharedValue(false);
  // Mirror the device's zoom bounds into shared values so the worklets always clamp against
  // the current device (bounds change on flip / lens device).
  const minSv = useSharedValue(minZoom);
  const maxSv = useSharedValue(maxZoom);
  useEffect(() => {
    minSv.set(minZoom);
    maxSv.set(maxZoom);
  }, [minZoom, maxZoom, minSv, maxSv]);

  // The gestures are memoized but the recorder's callbacks are recreated each render —
  // dispatch through refs so a gesture never calls a stale closure over recording state.
  const onPhotoRef = useRef(onPhoto);
  const onStopRef = useRef(onStop);
  const onHoldStartRef = useRef(onHoldStart);
  const onHoldEndRef = useRef(onHoldEnd);
  const onFocusRef = useRef(onFocus);
  onPhotoRef.current = onPhoto;
  onStopRef.current = onStop;
  onHoldStartRef.current = onHoldStart;
  onHoldEndRef.current = onHoldEnd;
  onFocusRef.current = onFocus;

  // Still capture gives its own tap feedback. The hold haptic has to fire before the recorder
  // mutes haptics for the take.
  const firePhoto = useCallback(() => onPhotoRef.current(), []);
  const fireStop = useCallback(() => onStopRef.current(), []);
  const fireHoldStart = useCallback(() => {
    haptics.pickUp();
    onHoldStartRef.current();
  }, []);
  const fireHoldEnd = useCallback(() => onHoldEndRef.current(), []);
  const fireFocus = useCallback((x: number, y: number) => onFocusRef.current(x, y), []);

  const { buttonGesture, screenGesture } = useMemo(() => {
    const writeZoom = (next: number) => {
      'worklet';
      // A finger took over (cancelling any chip ramp): the highlight follows the live zoom again.
      chipTarget.set(-1);
      zoomSv.set(next);
    };

    // Hold-to-record and vertical drag-zoom are ONE recognizer on the record button: the
    // long-press threshold activates it, then translationY drives zoom until release — no
    // cross-component touch coordination to race against the button.
    const holdPan = Gesture.Pan()
      .enabled(shutterEnabled)
      .activateAfterLongPress(TOUCH_HOLD_MS)
      // Touch-down on the button, before tap or hold has been decided.
      .onBegin(() => {
        recordingAtDown.set(recordingShown.get());
        pressed.set(true);
      })
      .onStart(() => {
        // The hold's own scale takes over from the press, in the same frame as its haptic.
        pressed.set(false);
        dragBase.set(zoomSv.get());
        // On an existing take a long press only zooms. Its release must not stop that take.
        if (recordingAtDown.get() || recordingShown.get()) return;
        holdActive.set(true);
        recordingShown.set(true);
        scheduleOnRN(fireHoldStart);
      })
      .onUpdate((e) => {
        // Finger up (negative translationY) zooms in; multiplicative so it scales with range.
        writeZoom(dragZoom(dragBase.get(), e.translationY, minSv.get(), maxSv.get()));
      })
      .onFinalize(() => {
        pressed.set(false);
        // Fires on END and CANCELLED alike (unmount, navigation) — the stop always lands.
        if (holdActive.get()) {
          holdActive.set(false);
          recordingShown.set(false);
          scheduleOnRN(fireHoldEnd);
        }
      });

    const recordTap = Gesture.Tap()
      .enabled(shutterEnabled)
      .maxDuration(TOUCH_HOLD_MS)
      .onEnd((_e, success) => {
        if (!success || recordingAtDown.get() !== recordingShown.get()) return;
        if (recordingAtDown.get()) {
          recordingShown.set(false);
          scheduleOnRN(fireStop);
        } else {
          scheduleOnRN(firePhoto);
        }
      });

    // Two-finger pinch on the preview surface, mapped multiplicatively onto the zoom factor.
    const pinch = Gesture.Pinch()
      .enabled(enabled)
      // A two-finger pinch on the preview must not cancel an in-flight hold-record.
      .simultaneousWithExternalGesture(holdPan)
      .onStart(() => {
        pinchBase.set(zoomSv.get());
      })
      .onUpdate((e) => {
        const next = pinchBase.get() * e.scale ** PINCH_SENSITIVITY;
        writeZoom(Math.min(Math.max(next, minSv.get()), maxSv.get()));
      });

    // Single-finger tap on the preview → focus to that point (tap-to-focus). One finger vs the
    // pinch's two, so they coexist; the record button owns its own taps separately.
    const focusTap = Gesture.Tap()
      .enabled(enabled)
      .maxDuration(RECORD_HOLD_MS)
      .onEnd((e, success) => {
        if (success) scheduleOnRN(fireFocus, e.x, e.y);
      });

    return {
      buttonGesture: Gesture.Exclusive(holdPan, recordTap),
      screenGesture: Gesture.Simultaneous(pinch, focusTap),
    };
  }, [
    enabled,
    shutterEnabled,
    firePhoto,
    fireStop,
    fireHoldStart,
    fireHoldEnd,
    fireFocus,
    zoomSv,
    chipTarget,
    dragBase,
    pinchBase,
    holdActive,
    recordingAtDown,
    recordingShown,
    pressed,
    minSv,
    maxSv,
  ]);

  // Reset to the neutral 1x lens — on a flip, and once when the device (and its real neutral
  // factor) first resolves, so the camera opens at 1x instead of the ultra-wide minZoom.
  const resetZoom = useCallback(() => {
    chipTarget.set(-1);
    zoomSv.set(Math.min(Math.max(neutralZoom, minZoom), maxZoom));
  }, [zoomSv, chipTarget, neutralZoom, minZoom, maxZoom]);

  // Animate zoom to a specific factor — used by the lens chips (0.5x / 1x / Tele are zoom
  // presets). VisionCamera switches the physical camera as the factor crosses the device's
  // lens-switch boundaries, so a short timing animation gives the smooth lens transition their
  // startZoomAnimation API is meant for (a direct gesture write below cancels it, as expected).
  // Runs under Reduce Motion too: it's the camera moving between lenses, not UI decoration, and
  // a jump would make the lens switch itself abrupt.
  // The target is cleared only by a ramp that FINISHED: one cut short by another chip already
  // carries that chip's target, and a finger or reset clears it itself.
  const setZoomTo = useCallback(
    (factor: number) => {
      const target = Math.min(Math.max(factor, minZoom), maxZoom);
      chipTarget.set(target);
      zoomSv.set(
        withTiming(target, { duration: 220, reduceMotion: ReduceMotion.Never }, (finished) => {
          'worklet';
          if (finished) chipTarget.set(-1);
        }),
      );
    },
    [zoomSv, chipTarget, minZoom, maxZoom],
  );

  return {
    zoomSv,
    chipTarget,
    holdActive,
    pressed,
    buttonGesture,
    screenGesture,
    resetZoom,
    setZoomTo,
  };
}
