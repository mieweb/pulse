import { expect, it, jest } from '@jest/globals';
import { BackHandler } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';

import { useWatchDismiss } from './watch-dismiss';

jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
let mockCleanup: (() => void) | undefined;
jest.mock('react', () => ({
  useMemo: (create: () => unknown) => create(),
  useEffect: (effect: () => (() => void) | undefined) => {
    mockCleanup?.();
    mockCleanup = effect();
  },
}));
jest.mock('react-native', () => ({
  BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));
jest.mock('react-native-reanimated', () => ({
  useSharedValue: (value: unknown) => ({
    get: () => value,
    set: (next: unknown) => (value = next),
  }),
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (callback: () => void) => callback(),
}));

function usePlayer(focused = true) {
  const close = jest.fn();
  const preview = { pan: Gesture.Pan(), pinch: Gesture.Pinch() };
  const gesture = useWatchDismiss(focused, close, preview);
  const manager = {
    handlerTag: 1,
    begin: jest.fn(),
    activate: jest.fn(),
    fail: jest.fn(),
    end: jest.fn(),
  };
  const down = (...xs: number[]) => {
    const touches = xs.map((x, id) => ({ id, x, y: 150, absoluteX: x, absoluteY: 150 }));
    gesture.handlers.onTouchesDown!(
      {
        handlerTag: 1,
        state: xs.length > 1 ? 4 : 2,
        eventType: 1,
        pointerType: 0,
        numberOfTouches: xs.length,
        allTouches: touches,
        changedTouches: touches.slice(-1),
      },
      manager,
    );
  };
  const end = (x: number, y = 150, velocityX = 0, success = true) => {
    gesture.handlers.onEnd!(
      {
        handlerTag: 1,
        state: 5,
        oldState: 4,
        numberOfPointers: 0,
        pointerType: 0,
        x,
        y,
        absoluteX: x,
        absoluteY: y,
        // Only the last few points of motion happened after activation.
        translationX: 5,
        translationY: 0,
        velocityX,
        velocityY: 0,
      },
      success,
    );
  };
  return { close, preview, gesture, manager, down, end };
}

it('yields non-edge touches to the scrubber and zoomed preview without blocking a pinch', () => {
  const { gesture, preview, down, end, manager, close } = usePlayer();
  expect(gesture.config.hitSlop).toBeUndefined();
  expect(gesture.config.blocksHandlers).toEqual([preview.pan]);
  expect(gesture.config.simultaneousWith).toEqual([preview.pinch]);
  expect(gesture.config).toMatchObject({
    maxPointers: 1,
    activeOffsetXEnd: 12,
    failOffsetYStart: -16,
    failOffsetYEnd: 16,
  });
  down(24);
  expect(manager.fail).toHaveBeenCalledTimes(1);
  end(150);
  expect(close).not.toHaveBeenCalled();
});

it('disqualifies an active swipe when a second finger lands away from the edge', () => {
  const { down, end, manager, close } = usePlayer();
  down(4);
  down(19, 240);
  expect(manager.fail).toHaveBeenCalledTimes(1);
  end(125);
  expect(close).not.toHaveBeenCalled();
  down(4);
  end(125);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each<[string, number, number, number, boolean, number]>([
  ['deliberate drag', 64, 15, 0, true, 1],
  ['short flick', 24, -6, 600, true, 1],
  ['too short even at speed', 23, 0, 800, true, 0],
  ['small drag', 63, 0, 40, true, 0],
  ['mostly vertical drag', 80, -120, 750, true, 0],
  ['reversed drag', -10, 0, -500, true, 0],
  ['cancelled swipe', 150, 0, 800, false, 0],
])('%s measured from touch-down', (_name, dx, dy, velocityX, success, closes) => {
  const { close, down, end } = usePlayer();
  down(18);
  end(18 + dx, 150 + dy, velocityX, success);
  expect(close).toHaveBeenCalledTimes(closes);
});

it('routes system Back to Close only while Watch is focused', () => {
  const listen = jest.mocked(BackHandler.addEventListener).mockClear();
  const remove = jest.fn();
  listen.mockReturnValueOnce({ remove });
  const { close } = usePlayer();
  const [event, back] = listen.mock.lastCall!;
  expect(event).toBe('hardwareBackPress');
  expect(back({ type: event, timeStamp: 1 })).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  expect(usePlayer(false).gesture.config.enabled).toBe(false);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(listen).toHaveBeenCalledTimes(1);
});
