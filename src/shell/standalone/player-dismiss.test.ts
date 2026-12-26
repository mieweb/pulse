import { beforeEach, expect, it, jest } from '@jest/globals';
import { router } from 'expo-router';
import { BackHandler } from 'react-native';

import {
  PlayerScreen,
  usePlayerBack,
  usePlayerNavigation,
  type PlayerBack,
} from './player-dismiss';

let mockIsFocused = () => true;
type Effect = () => (() => void) | void;
const mockLayoutEffects = new Map<Effect, ReturnType<Effect>>();
const mockPassiveEffects: Effect[] = [];
function mockLayoutEffect(effect: Effect) {
  mockLayoutEffects.set(effect, effect());
}
function flushPassiveEffects() {
  const cleanups = mockPassiveEffects.splice(0).map((effect) => effect());
  return () => {
    for (const cleanup of cleanups) cleanup?.();
  };
}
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
  mockPassiveEffects.length = 0;
  jest.clearAllMocks();
});
jest.mock('expo-router', () => ({
  useIsFocused: () => mockIsFocused(),
  useNavigation: () => ({ isFocused: mockIsFocused }),
  router: { canGoBack: jest.fn(() => true), back: jest.fn(), replace: jest.fn() },
}));
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
  useLayoutEffect: mockLayoutEffect,
  useImperativeHandle: (ref: PlayerBack, create: () => () => void) => {
    mockLayoutEffect(() => {
      ref.current = create();
      return () => {
        ref.current = null;
      };
    });
  },
  useEffect: (effect: Effect) => mockPassiveEffects.push(effect),
}));
jest.mock('react-native', () => ({
  View: 'View',
  BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));

it('routes system Back to Close only while the player is focused', () => {
  const listen = jest.mocked(BackHandler.addEventListener);
  const remove = jest.fn();
  listen.mockReturnValueOnce({ remove });
  const close = jest.fn();
  PlayerScreen({ back: usePlayerBack(), onClose: close });
  const blur = flushPassiveEffects();
  const [event, back] = listen.mock.lastCall!;
  expect(event).toBe('hardwareBackPress');
  expect(back({ type: event, timeStamp: 1 })).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  mockIsFocused = () => false;
  blur();
  usePlayerBack();
  flushPassiveEffects();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(listen).toHaveBeenCalledTimes(1);
});

it('handles Close and Android Back together only once', () => {
  const { close } = usePlayerNavigation();
  PlayerScreen({ back: usePlayerBack(), onClose: close });
  flushPassiveEffects();
  const [type, press] = jest.mocked(BackHandler.addEventListener).mock.lastCall!;
  close();
  expect(press({ type, timeStamp: 1 })).toBe(true);
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('routes Back to the replacement request before passive effects run', () => {
  const back = usePlayerBack();
  const first = usePlayerNavigation();
  const oldClose = jest.fn(first.close);
  PlayerScreen({ back, onClose: oldClose });
  flushPassiveEffects();
  const listen = jest.mocked(BackHandler.addEventListener);
  const [type, press] = listen.mock.lastCall!;

  // The route and its listener survive while React replaces the keyed screen.
  mockUnmount();
  const next = usePlayerNavigation();
  const newClose = jest.fn(next.close);
  PlayerScreen({ back, onClose: newClose });
  // Fire the existing listener after layout, before any new passive effects run.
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
  const close = jest.fn();
  PlayerScreen({ back: usePlayerBack(), onClose: close });
  flushPassiveEffects();
  const [type, back] = jest.mocked(BackHandler.addEventListener).mock.lastCall!;
  focused = false;
  expect(back({ type, timeStamp: 1 })).toBe(false);
  expect(close).not.toHaveBeenCalled();
});

it('allows Close only after returning from the editor', () => {
  const { close, navigate } = usePlayerNavigation();
  const openEditor = jest.fn();
  navigate(openEditor);
  navigate(openEditor);
  close();
  expect(openEditor).toHaveBeenCalledTimes(1);
  expect(router.back).not.toHaveBeenCalled();
  mockRefocus();
  close();
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('ignores late frame preparation if Close already won', () => {
  const { close, navigate } = usePlayerNavigation();
  const openEditor = jest.fn();
  close();
  navigate(openEditor);
  expect(openEditor).not.toHaveBeenCalled();
  expect(router.back).toHaveBeenCalledTimes(1);
});
