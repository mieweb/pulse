import { useEffect, useMemo } from 'react';
import { BackHandler } from 'react-native';
import { Gesture, type PanGesture, type PinchGesture } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

export type WatchPreview = { pan: PanGesture; pinch: PinchGesture; bottom: number };

export function useWatchDismiss(focused: boolean, close: () => void, preview?: WatchPreview) {
  const origin = useSharedValue<{ x: number; y: number } | null>(null);
  const { pan, pinch, bottom = Infinity } = preview ?? {};

  // Android can claim the edge swipe before the player sees it.
  useEffect(() => {
    if (!focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [focused, close]);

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
        origin.set({ x: touch.x, y: touch.y });
      })
      .onEnd(({ x, y, velocityX }, success) => {
        // Native pan translation resets at activation, after the finger has already moved.
        const start = origin.get();
        if (!success || !start) return;
        const dx = x - start.x;
        if (dx <= Math.abs(y - start.y)) return;
        if (dx >= 64 || (dx >= 24 && velocityX >= 600)) scheduleOnRN(close);
      });
    if (pan) swipe.blocksExternalGesture(pan);
    if (pinch) swipe.simultaneousWithExternalGesture(pinch);
    return swipe;
  }, [focused, close, origin, pan, pinch, bottom]);
}
