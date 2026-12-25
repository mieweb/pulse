import { expect, it, jest } from '@jest/globals';
import { router } from 'expo-router';
import { BackHandler } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';

import { useWatchClose, useWatchDismiss } from './watch-dismiss';

let mockIsFocused = () => true;
jest.mock('expo-router', () => ({
  useNavigation: () => ({ isFocused: mockIsFocused }),
  router: { canGoBack: jest.fn(() => true), back: jest.fn(), replace: jest.fn() },
}));
jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
let mockCleanup: (() => void) | undefined;
let mockUnmount: () => void;
jest.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (effect: () => () => void) => {
    mockUnmount = effect();
  },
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
  scheduleOnRN: jest.fn((callback: () => void) => callback()),
}));

function usePlayer(focused = true, close: () => void = jest.fn()) {
  const preview = { pan: Gesture.Pan(), pinch: Gesture.Pinch(), bottom: 700 };
  const gesture = useWatchDismiss(focused, close, preview);
  const manager = {
    handlerTag: 1,
    begin: jest.fn(),
    activate: jest.fn(),
    fail: jest.fn(),
    end: jest.fn(),
  };
  const down = (x: number, y = 150, ...otherXs: number[]) => {
    const touches = [x, ...otherXs].map((x, id) => ({ id, x, y, absoluteX: x, absoluteY: y }));
    gesture.handlers.onTouchesDown!(
      {
        handlerTag: 1,
        state: touches.length > 1 ? 4 : 2,
        eventType: 1,
        pointerType: 0,
        numberOfTouches: touches.length,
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

it('releases leftward drags to a zoomed preview and lets a pinch start', () => {
  const { gesture, preview, down, end, manager, close } = usePlayer();
  expect(gesture.config.hitSlop).toBeUndefined();
  expect(gesture.config.blocksHandlers).toEqual([preview.pan]);
  expect(gesture.config.simultaneousWith).toEqual([preview.pinch]);
  expect(gesture.config).toMatchObject({
    maxPointers: 1,
    activeOffsetXEnd: 12,
    failOffsetXStart: -6,
    failOffsetYStart: -16,
    failOffsetYEnd: 16,
  });
  down(24);
  expect(manager.fail).toHaveBeenCalledTimes(1);
  end(150);
  expect(close).not.toHaveBeenCalled();
});

it('leaves the timeline and its margin out of the app swipe recognizer', () => {
  const { down, end, manager, close, preview } = usePlayer();
  for (const x of [5, 23, 26, 33]) {
    down(x, preview.bottom);
    end(180, preview.bottom - 20, 900);
  }
  expect(manager.fail).toHaveBeenCalledTimes(4);
  expect(close).not.toHaveBeenCalled();

  down(5, preview.bottom - 1);
  end(180, preview.bottom - 1);
  expect(close).toHaveBeenCalledTimes(1);
});

it('disqualifies an active swipe when a second finger lands away from the edge', () => {
  const { down, end, manager, close } = usePlayer();
  down(4);
  down(19, 150, 240);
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

it.each(['button', 'Android Back'])(
  'ignores a queued swipe after the %s closes a reply',
  (exit) => {
    const back = jest.mocked(router.back).mockClear();
    const queue = jest
      .mocked(scheduleOnRN)
      .mockClear()
      .mockImplementationOnce(() => {});
    mockIsFocused = () => true;
    const close = useWatchClose();
    const { down, end } = usePlayer(true, close);
    down(4);
    end(125);
    const [swipe] = queue.mock.lastCall!;
    expect(back).not.toHaveBeenCalled();
    if (exit === 'button') close();
    else {
      const [type, handler] = jest.mocked(BackHandler.addEventListener).mock.lastCall!;
      handler({ type, timeStamp: 1 });
    }
    // Expo can still report focus until it processes the first Back request.
    expect(back).toHaveBeenCalledTimes(1);
    swipe();
    expect(back).toHaveBeenCalledTimes(1);
  },
);

it('checks live focus without consuming the paused parent’s close', () => {
  const back = jest.mocked(router.back).mockClear();
  let top = 'parent';
  mockIsFocused = () => top === 'parent';
  const closeParent = useWatchClose();
  top = 'reply';
  mockIsFocused = () => top === 'reply';
  const closeReply = useWatchClose();
  closeParent();
  expect(back).not.toHaveBeenCalled();
  closeReply();
  top = 'parent';
  closeReply();
  expect(back).toHaveBeenCalledTimes(1);
  closeParent();
  expect(back).toHaveBeenCalledTimes(2);
});

it('ignores the previous request on a reused route and closes a root player once', () => {
  mockIsFocused = () => true;
  const replace = jest.mocked(router.replace).mockClear();
  jest.mocked(router.canGoBack).mockReturnValueOnce(false);
  const stale = useWatchClose();
  mockUnmount();
  const close = useWatchClose();
  stale();
  expect(replace).not.toHaveBeenCalled();
  close();
  close();
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledWith('/');
});
