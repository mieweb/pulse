import { expect, it, jest } from '@jest/globals';
import type { GestureStateManager, GestureTouchEvent } from 'react-native-gesture-handler';

import { usePreviewZoom } from './use-preview-zoom';

// Exercise the callbacks built by RNGH itself, without loading its native views in Node.
jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
const mockZoomed = { scale: 2, x: 0, y: 0 };
const mockSettled = jest.fn();
jest.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useState: () => [mockZoomed, mockSettled],
  useLayoutEffect: () => {},
  useCallback: (callback: unknown) => callback,
  useMemo: (create: () => unknown) => create(),
}));
jest.mock('react-native-reanimated', () => ({
  useSharedValue: (value: unknown) => ({
    get: () => value,
    set: (next: unknown) => (value = next),
  }),
  useAnimatedStyle: () => ({}),
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

it('suppresses background pan and playback for a two-finger sequence, then accepts a fresh touch', () => {
  const toggle = jest.fn();
  const stage = { width: 200, height: 200 };
  const zoom = usePreviewZoom('draft', true, stage, stage, toggle, 1);
  zoom.apply(mockZoomed);
  const pinch = zoom.overlay.pinch.handlers;
  const { pan } = zoom.overlay;
  expect(pan.config.enabled).toBe(true);
  const down = (numberOfTouches: number) =>
    pinch.onTouchesDown!({ numberOfTouches } as GestureTouchEvent, {} as GestureStateManager);
  const endTap = zoom.tap.handlers.onEnd!;
  const center = {
    handlerTag: 1,
    pointerType: 0,
    oldState: 2,
    state: 4,
    numberOfPointers: 2,
    focalX: 100,
    focalY: 100,
    scale: 1,
    velocity: 0,
  } as const;
  const tapEvent = {
    ...center,
    numberOfPointers: 1,
    x: 100,
    y: 100,
    absoluteX: 100,
    absoluteY: 100,
  };

  down(1);
  down(2);
  pinch.onStart!(center);
  pinch.onUpdate!({ ...center, scale: 1.5 });
  // A child may have tracked just one finger if the other landed on a caption.
  pan.handlers.onChange!({ changeX: 30, changeY: 10 });
  pinch.onUpdate!({ ...center, numberOfPointers: 1, focalX: 150 });
  pinch.onEnd!(center, true);
  endTap(tapEvent, true);
  expect(mockSettled).toHaveBeenLastCalledWith({ scale: 3, x: 0, y: 0 });
  expect(toggle).not.toHaveBeenCalled();

  down(1);
  endTap({ ...tapEvent, x: 178, y: 64 }, true);
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(toggle).toHaveBeenCalledWith(178, 64);
  down(1);
  pan.handlers.onChange!({ changeX: 30, changeY: 10 });
  pan.handlers.onEnd!(
    { ...tapEvent, translationX: 30, translationY: 10, velocityX: 0, velocityY: 0 },
    true,
  );
  endTap(tapEvent, false);
  expect(mockSettled).toHaveBeenLastCalledWith({ scale: 3, x: 30, y: 10 });
  expect(toggle).toHaveBeenCalledTimes(1);
});
