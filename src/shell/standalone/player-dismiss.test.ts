import { beforeEach, expect, it, jest } from '@jest/globals';
import { router } from 'expo-router';
import { BackHandler } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import { measure } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import {
  usePlayerBack,
  usePlayerDismiss,
  usePlayerNavigation,
  type PlayerBack,
  type PlayerPreview,
} from './player-dismiss';

let mockIsFocused = () => true;
type LayoutEffect = () => (() => void) | undefined;
const mockLayoutEffects = new Map<LayoutEffect, ReturnType<LayoutEffect>>();
function mockUnmount() {
  for (const cleanup of mockLayoutEffects.values()) cleanup?.();
  mockLayoutEffects.clear();
}
function mockRefocus() {
  // React cleans up the focused layout effects on blur and restores them on return.
  for (const [effect, cleanup] of mockLayoutEffects) {
    cleanup?.();
    mockLayoutEffects.set(effect, effect());
  }
}
beforeEach(() => {
  mockIsFocused = () => true;
  mockLayoutEffects.clear();
  mockCleanup = undefined;
  jest.clearAllMocks();
});
jest.mock('expo-router', () => ({
  useIsFocused: () => mockIsFocused(),
  useNavigation: () => ({ isFocused: mockIsFocused }),
  router: { canGoBack: jest.fn(() => true), back: jest.fn(), replace: jest.fn() },
}));
jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
let mockCleanup: (() => void) | undefined;
jest.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (effect: LayoutEffect) => {
    mockLayoutEffects.set(effect, effect());
  },
  useImperativeHandle: (ref: PlayerBack, create: () => () => void) => {
    const attach = () => {
      ref.current = create();
      return () => {
        ref.current = null;
      };
    };
    mockLayoutEffects.set(attach, attach());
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
  measure: jest.fn(),
  useSharedValue: (value: unknown) => ({
    get: () => value,
    set: (next: unknown) => (value = next),
  }),
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: jest.fn((callback: (generation: number) => void, generation: number) =>
    callback(generation),
  ),
}));

function usePlayer(close: () => void = jest.fn(), thread?: PlayerPreview['thread']) {
  const preview = { pan: Gesture.Pan(), pinch: Gesture.Pinch(), bottom: 700, thread };
  const back = usePlayerBack();
  const gesture = usePlayerDismiss(back, close, preview);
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

it('routes system Back to Close only while the player is focused', () => {
  const listen = jest.mocked(BackHandler.addEventListener);
  const remove = jest.fn();
  listen.mockReturnValueOnce({ remove });
  const { close } = usePlayer();
  const [event, back] = listen.mock.lastCall!;
  expect(event).toBe('hardwareBackPress');
  expect(back({ type: event, timeStamp: 1 })).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  mockIsFocused = () => false;
  expect(usePlayer().gesture.config.enabled).toBe(false);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(listen).toHaveBeenCalledTimes(1);
});

it.each(['button', 'Android Back'])(
  'ignores a queued swipe after the %s closes a reply',
  (exit) => {
    const back = router.back;
    const queue = jest.mocked(scheduleOnRN).mockImplementationOnce(() => {});
    const { close } = usePlayerNavigation();
    const { down, end } = usePlayer(close);
    down(4);
    end(125);
    const [swipe, ...args] = queue.mock.lastCall!;
    expect(back).not.toHaveBeenCalled();
    if (exit === 'button') close();
    else {
      const [type, handler] = jest.mocked(BackHandler.addEventListener).mock.lastCall!;
      handler({ type, timeStamp: 1 });
    }
    // Expo can still report focus until it processes the first Back request.
    expect(back).toHaveBeenCalledTimes(1);
    swipe(...args);
    expect(back).toHaveBeenCalledTimes(1);
  },
);

it('routes Back to the replacement request before passive effects run', () => {
  const back = usePlayerBack();
  const first = usePlayerNavigation();
  const oldClose = jest.fn(first.close);
  usePlayerDismiss(back, oldClose);
  const listen = jest.mocked(BackHandler.addEventListener);
  const [type, press] = listen.mock.lastCall!;

  // The route and its listener survive while React replaces the keyed screen.
  mockUnmount();
  const next = usePlayerNavigation();
  const newClose = jest.fn(next.close);
  usePlayerDismiss(back, newClose);
  first.close();
  expect(router.back).not.toHaveBeenCalled();
  expect(press({ type, timeStamp: 1 })).toBe(true);
  expect(listen).toHaveBeenCalledTimes(1);
  expect(oldClose).not.toHaveBeenCalled();
  expect(newClose).toHaveBeenCalledTimes(1);
  expect(router.back).toHaveBeenCalledTimes(1);
  mockUnmount();
  expect(press({ type, timeStamp: 2 })).toBe(false);
});

it('permits repeated seeks but blocks them as soon as a reply starts opening', () => {
  let focused = true;
  mockIsFocused = () => focused;
  const { canAct, navigate } = usePlayerNavigation();
  expect(canAct()).toBe(true);
  expect(canAct()).toBe(true);
  navigate(() => {});
  expect(canAct()).toBe(false);
  mockRefocus();
  expect(canAct()).toBe(true);
  focused = false;
  expect(canAct()).toBe(false);
  mockUnmount();
  focused = true;
  expect(canAct()).toBe(false);
});

it('checks live focus without consuming the paused parent’s close', () => {
  const back = router.back;
  let top = 'parent';
  mockIsFocused = () => top === 'parent';
  const { close: closeParent } = usePlayerNavigation();
  top = 'reply';
  mockIsFocused = () => top === 'reply';
  const { close: closeReply } = usePlayerNavigation();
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
  const replace = router.replace;
  jest.mocked(router.canGoBack).mockReturnValueOnce(false);
  const { close: stale } = usePlayerNavigation();
  mockUnmount();
  const { close } = usePlayerNavigation();
  stale();
  expect(replace).not.toHaveBeenCalled();
  close();
  close();
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledWith('/');
});

it('leaves Back to the new screen before the previous listener is removed', () => {
  let focused = true;
  mockIsFocused = () => focused;
  const { close } = usePlayer();
  const [type, back] = jest.mocked(BackHandler.addEventListener).mock.lastCall!;
  focused = false;
  expect(back({ type, timeStamp: 1 })).toBe(false);
  expect(close).not.toHaveBeenCalled();
});

it('keeps a queued swipe from popping the editor and re-enables Close on return', () => {
  const { close, navigate } = usePlayerNavigation();
  const queue = jest.mocked(scheduleOnRN).mockImplementationOnce(() => {});
  const { down, end } = usePlayer(close);
  down(8);
  end(120);
  const [swipe, ...args] = queue.mock.lastCall!;
  const openEditor = jest.fn();
  navigate(openEditor);
  swipe(...args);
  navigate(openEditor);
  expect(openEditor).toHaveBeenCalledTimes(1);
  expect(router.back).not.toHaveBeenCalled();

  mockRefocus();
  swipe(...args);
  expect(router.back).not.toHaveBeenCalled();
  down(8);
  end(120);
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('ignores a drag that started before focus returned even if it ends afterwards', () => {
  const { down, end, close } = usePlayer();
  down(8);
  mockRefocus();
  end(120);
  expect(close).not.toHaveBeenCalled();
  down(8);
  end(120);
  expect(close).toHaveBeenCalledTimes(1);
});

it('ignores late frame preparation if Close already won', () => {
  const { close, navigate } = usePlayerNavigation();
  const openEditor = jest.fn();
  close();
  navigate(openEditor);
  expect(openEditor).not.toHaveBeenCalled();
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('reserves the measured thread at touch-down and leaves exposed picture swipes available', () => {
  const thread = jest.fn() as unknown as PlayerPreview['thread'];
  const panel = { pageX: 14, pageY: 420, width: 332, height: 280, x: 14, y: 420 };
  jest.mocked(measure).mockReturnValue(panel);
  const { down, end, manager, close } = usePlayer(undefined, thread);
  down(20, 500);
  end(175, 500);
  expect(manager.fail).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  down(13, 500);
  end(175, 500);
  down(20, 419);
  end(175, 419);
  expect(close).toHaveBeenCalledTimes(2);

  jest.mocked(measure).mockReturnValue({ ...panel, pageY: 380 });
  down(20, 419);
  end(175, 419);
  expect(close).toHaveBeenCalledTimes(2);
});

it('protects a wide collapsed button and releases its area when the button disappears', () => {
  const thread = jest.fn() as unknown as PlayerPreview['thread'];
  jest.mocked(measure).mockReturnValue({
    pageX: 14,
    pageY: 656,
    width: 332,
    height: 44,
    x: 14,
    y: 656,
  });
  const { down, end, close } = usePlayer(undefined, thread);
  down(20, 678);
  end(140, 678);
  expect(close).not.toHaveBeenCalled();
  down(5, 678);
  end(140, 678);
  expect(close).toHaveBeenCalledTimes(1);

  const noButton = usePlayer();
  noButton.down(20, 678);
  noButton.end(140, 678);
  expect(noButton.close).toHaveBeenCalledTimes(1);
  expect(measure).toHaveBeenCalledTimes(2);
});
