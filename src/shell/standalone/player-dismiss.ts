import { useIsFocused, useNavigation } from 'expo-router';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react';
import { BackHandler, type View } from 'react-native';
import { Gesture, type PanGesture, type PinchGesture } from 'react-native-gesture-handler';
import { measure, useSharedValue, type AnimatedRef } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { closeToHome } from './navigation';

export type PlayerPreview = {
  pan: PanGesture;
  pinch: PinchGesture;
  bottom: number;
  thread?: AnimatedRef<View>;
};

// The route survives replacement of its keyed playback request. Keep one listener
// and let the mounted screen supply Close (including cancellation of a pending reply).
export function usePlayerBack() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const handler = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused() || !handler.current) return false;
      handler.current();
      return true;
    });
    return () => sub.remove();
  }, [focused, navigation]);
  return handler;
}

export type PlayerBack = ReturnType<typeof usePlayerBack>;

// Expo queues pushes and Back. The first action wins until the player regains focus.
export function usePlayerNavigation() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const available = useRef(false);
  useLayoutEffect(() => {
    available.current = focused;
    return () => {
      // A new playback request can replace this one on the same focused route.
      available.current = false;
    };
  }, [focused]);
  const canAct = useCallback(() => available.current && navigation.isFocused(), [navigation]);
  const navigate = useCallback(
    (action: () => void) => {
      if (!canAct()) return;
      available.current = false;
      try {
        action();
      } catch (error) {
        available.current = true;
        throw error;
      }
    },
    [canAct],
  );
  const close = useCallback(() => navigate(closeToHome), [navigate]);
  return { close, navigate, canAct };
}

function useSwipeClose(focused: boolean, close: () => void) {
  const generation = useSharedValue(0);
  const currentGeneration = useRef(0);

  // A swipe can stay queued until after a round trip to a reply or the editor.
  // Invalidate it synchronously on JS, then update the touch-down value on the UI thread.
  useLayoutEffect(() => {
    if (!focused) return;
    return () => {
      currentGeneration.current += 1;
      generation.set(currentGeneration.current);
    };
  }, [focused, generation]);
  const closeSwipe = useCallback(
    (startGeneration: number) => {
      if (startGeneration === currentGeneration.current) close();
    },
    [close],
  );
  return { generation, closeSwipe };
}

export function usePlayerDismiss(back: PlayerBack, close: () => void, preview?: PlayerPreview) {
  const focused = useIsFocused();
  useImperativeHandle(back, () => close, [close]);
  const origin = useSharedValue<{ x: number; y: number; generation: number } | null>(null);
  const { generation, closeSwipe } = useSwipeClose(focused, close);
  const { pan, pinch, bottom = Infinity, thread } = preview ?? {};

  return useMemo(() => {
    const swipe = Gesture.Pan()
      .enabled(focused)
      .maxPointers(1)
      .activeOffsetX(12)
      .failOffsetX(-6)
      .failOffsetY([-16, 16])
      .onTouchesDown((event, manager) => {
        // A narrow hitSlop would hide a second finger outside the edge on iOS.
        // Exclude the full controls band, including the space beside the scrubber.
        const touch = event.allTouches[0];
        if (event.numberOfTouches !== 1 || !touch || touch.x >= 24 || touch.y >= bottom) {
          origin.set(null);
          manager.fail();
          return;
        }
        // Measure on the UI thread at touch-down, before the list can scroll or resize.
        if (thread) {
          const panel = measure(thread);
          if (
            !panel ||
            (touch.absoluteX >= panel.pageX &&
              touch.absoluteX < panel.pageX + panel.width &&
              touch.absoluteY >= panel.pageY &&
              touch.absoluteY < panel.pageY + panel.height)
          ) {
            origin.set(null);
            manager.fail();
            return;
          }
        }
        origin.set({ x: touch.x, y: touch.y, generation: generation.get() });
      })
      .onEnd(({ x, y, velocityX }, success) => {
        // Native pan translation resets at activation, after the finger has already moved.
        const start = origin.get();
        if (!success || !start) return;
        const dx = x - start.x;
        if (dx <= Math.abs(y - start.y)) return;
        if (dx >= 64 || (dx >= 24 && velocityX >= 600)) scheduleOnRN(closeSwipe, start.generation);
      });
    if (pan) swipe.blocksExternalGesture(pan);
    if (pinch) swipe.simultaneousWithExternalGesture(pinch);
    return swipe;
  }, [focused, closeSwipe, origin, generation, pan, pinch, bottom, thread]);
}
