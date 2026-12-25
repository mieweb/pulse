import { Gesture } from 'react-native-gesture-handler';

/** Only claim the screen edge. The scrubber's touch target starts 26 points in. */
export function watchDismissGesture(enabled: boolean, close: () => void) {
  return Gesture.Pan()
    .enabled(enabled)
    .hitSlop({ left: 0, width: 24 })
    .maxPointers(1)
    .activeOffsetX(12)
    .failOffsetY([-16, 16])
    .runOnJS(true)
    .onEnd(({ translationX, translationY, velocityX }, success) => {
      if (!success || translationX <= Math.abs(translationY)) return;
      if (translationX >= 64 || (translationX >= 24 && velocityX >= 600)) close();
    });
}
