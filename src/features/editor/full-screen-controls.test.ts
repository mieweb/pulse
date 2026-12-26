import { expect, it, jest } from '@jest/globals';
import type { LongPressGesture } from 'react-native-gesture-handler';

import { usePreviewGestures } from './full-screen-controls';
import { usePreviewZoom } from './use-preview-zoom';

jest.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
  useMemo: (create: () => unknown) => create(),
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, jest.fn()],
}));
jest.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: jest.fn() },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: jest.fn(),
  FadeOut: { duration: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock('@/components/glass-pill', () => ({}));
jest.mock('@/components/icon', () => ({}));
jest.mock('@/components/playback-rate-button', () => ({}));
jest.mock('@/constants/theme', () => ({}));
jest.mock('@/hooks/use-theme', () => ({}));
jest.mock('@/hooks/use-text-size-key', () => ({}));
jest.mock('./full-screen-scrubber', () => ({}));
jest.mock('./preview-zoom-controls', () => ({}));
jest.mock('./use-preview-zoom', () => ({
  usePreviewZoom: jest.fn(() => ({
    tap: jest
      .requireMock<typeof import('react-native-gesture-handler')>('react-native-gesture-handler')
      .Gesture.Tap(),
  })),
}));

it('ignores picture taps and holds delivered after navigation claims the return time', () => {
  let active = true;
  const onPlay = jest.fn();
  const ctl = {
    jumpPreviewTo: jest.fn(() => true),
    getPlayheadMs: () => 12_000,
    startHold: jest.fn(),
    endHold: jest.fn(),
  };
  const size = { width: 360, height: 640 };
  const { pictureGesture } = usePreviewGestures({
    id: 'parent',
    enabled: true,
    fullScreen: true,
    holding: false,
    canAct: () => active,
    onPlay,
    ctl,
    viewport: size,
    picture: size,
    layout: { starts: [0], totalMs: 36_000 },
    controlsHeight: 110,
  });
  // The native tap queues this callback on JS before a reply opens.
  const tap = jest.mocked(usePreviewZoom).mock.lastCall![4]!;
  const hold = pictureGesture.toGestureArray()[0] as LongPressGesture;
  const event = {} as Parameters<NonNullable<typeof hold.handlers.onStart>>[0];
  active = false;
  tap(310, 200);
  tap(180, 200);
  hold.handlers.onStart!(event);
  expect(ctl.jumpPreviewTo).not.toHaveBeenCalled();
  expect(onPlay).not.toHaveBeenCalled();
  expect(ctl.startHold).not.toHaveBeenCalled();

  active = true;
  tap(310, 200);
  tap(180, 200);
  hold.handlers.onStart!(event);
  expect(ctl.jumpPreviewTo).toHaveBeenCalledWith(22_000);
  expect(onPlay).toHaveBeenCalledTimes(1);
  expect(ctl.startHold).toHaveBeenCalledTimes(1);
});
