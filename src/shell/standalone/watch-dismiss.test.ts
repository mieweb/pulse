import { expect, it, jest } from '@jest/globals';

import { watchDismissGesture } from './watch-dismiss';

jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));

it('limits dismissal to one finger starting left of the scrubber', () => {
  const gesture = watchDismissGesture(true, jest.fn());
  expect(gesture.config).toMatchObject({
    enabled: true,
    hitSlop: { left: 0, width: 24 },
    maxPointers: 1,
    activeOffsetXEnd: 12,
    failOffsetYStart: -16,
    failOffsetYEnd: 16,
  });
  expect(watchDismissGesture(false, jest.fn()).config.enabled).toBe(false);
});

it.each<[string, number, number, number, boolean, number]>([
  ['deliberate drag', 100, 15, 0, true, 1],
  ['short flick', 36, -6, 800, true, 1],
  ['small drag', 36, 0, 40, true, 0],
  ['mostly vertical drag', 80, -120, 750, true, 0],
  ['reversed drag', -10, 0, -500, true, 0],
  ['cancelled swipe', 150, 0, 800, false, 0],
])('%s', (_name, translationX, translationY, velocityX, success, closes) => {
  const close = jest.fn();
  const gesture = watchDismissGesture(true, close);
  gesture.handlers.onEnd!(
    {
      handlerTag: 1,
      state: 5,
      oldState: 4,
      numberOfPointers: 1,
      pointerType: 0,
      x: translationX,
      y: translationY,
      absoluteX: translationX,
      absoluteY: translationY,
      translationX,
      translationY,
      velocityX,
      velocityY: 0,
    },
    success,
  );
  expect(close).toHaveBeenCalledTimes(closes);
});
