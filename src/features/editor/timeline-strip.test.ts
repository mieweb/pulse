import { afterEach, expect, it, jest } from '@jest/globals';
import type { Gesture } from 'react-native-gesture-handler';
import type { SharedValue } from 'react-native-reanimated';

import { TimelineStrip } from './timeline-strip';
import { DP_PER_MS } from './timeline-geometry';

// Exercise the strip's actual gesture callbacks with native offsets and a controlled clock.
type ScrollHandlers = Record<
  'onBeginDrag' | 'onScroll' | 'onEndDrag' | 'onMomentumEnd',
  (event: { contentOffset: { x: number }; velocity?: { x: number } }, context: object) => void
>;
let mockScroll: ScrollHandlers;
function mockShared<T>(value: T) {
  return { get: () => value, set: (next: T) => (value = next) } as unknown as SharedValue<T>;
}
jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
  GestureDetector: 'GestureDetector',
}));
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useRef: (current: unknown) => ({ current }),
  useState: (init: unknown) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useMemo: (create: () => unknown) => create(),
}));
jest.mock('react-native', () => ({
  View: 'View',
  Dimensions: { get: () => ({ width: 375 }) },
  Platform: { OS: 'android', select: () => ({}) },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('react-native-reanimated', () => ({
  View: 'View',
  ScrollView: 'ScrollView',
  useAnimatedRef: () => ({}),
  useAnimatedStyle: () => ({}),
  useAnimatedReaction: () => {},
  useDerivedValue: () => {},
  useFrameCallback: () => {},
  useSharedValue: mockShared,
  useAnimatedScrollHandler: (handlers: ScrollHandlers) => (mockScroll = handlers),
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
jest.mock('@/components/icon', () => ({}));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}), useThemeMode: () => 'light' }));
jest.mock('@/constants/motion', () => ({}));
jest.mock('@/utils/haptics', () => ({}));
jest.mock('./clip-tile', () => ({ TILE_HEIGHT: 46 }));
jest.mock('./filmstrip', () => ({ useFrames: () => 0 }));
jest.mock('./timeline-canvas', () => ({ useCovers: () => [] }));
jest.mock('./timeline-speaker', () => ({}));
jest.mock('./use-preview-transport', () => ({ Mode: { idle: 0, scrub: 1, trim: 2 } }));

function mount() {
  jest.useFakeTimers();
  const timeMs = mockShared(0);
  const onDragStart = jest.fn();
  const onScrubEnd = jest.fn();
  type Props = Parameters<typeof TimelineStrip>[0];
  const props: Partial<Props> = {
    clips: [],
    selected: -1,
    layout: { starts: [], totalMs: 10000 },
    values: {
      timeMs,
      totalMs: mockShared(10000),
      mode: mockShared(0),
      covered: mockShared(0),
      trimTarget: mockShared(0),
      playing: mockShared(false),
      recordingEnd: mockShared<number | null>(null),
    },
    callouts: [],
    snapTargets: [],
    onDragStart,
    onScrubEnd,
  };
  const strip = TimelineStrip(props as Props);
  const pinch: ReturnType<typeof Gesture.Pinch> = strip.props.gesture.gestures[0];
  return { timeMs, onDragStart, onScrubEnd, pinch: pinch.handlers, scroll: mockScroll };
}

afterEach(() => {
  jest.useRealTimers();
});

const at = (ms: number) => ({ contentOffset: { x: ms * DP_PER_MS } });
const touch = {
  handlerTag: 1,
  pointerType: 0,
  oldState: 2,
  state: 1,
  numberOfPointers: 1,
  focalX: 100,
  focalY: 100,
  scale: 1,
  velocity: 0,
} as const;

it('keeps momentum and the next swipe when one finger lifts without pinching', () => {
  const { timeMs, onDragStart, onScrubEnd, pinch, scroll } = mount();
  const context = {};
  scroll.onBeginDrag(at(0), context);
  scroll.onEndDrag({ ...at(1000), velocity: { x: 1 } }, context);
  pinch.onFinalize?.(touch, false);
  jest.advanceTimersByTime(16);
  scroll.onScroll(at(2000), context);
  expect(timeMs.get()).toBe(2000);
  scroll.onMomentumEnd(at(2500), context);
  expect(onScrubEnd).toHaveBeenCalledWith(2500);
  scroll.onBeginDrag(at(2500), context);
  expect(onDragStart).toHaveBeenCalledTimes(2);
});

it.each([true, false])('keeps the settle window after an active pinch (success %s)', (success) => {
  const { onDragStart, pinch, scroll } = mount();
  const context = {};
  pinch.onStart!({ ...touch, state: 4, numberOfPointers: 2 });
  const end = { ...touch, oldState: 4, state: success ? 5 : 3 } as const;
  pinch.onEnd!(end, success);
  pinch.onFinalize?.(end, success);
  scroll.onBeginDrag(at(0), context);
  expect(onDragStart).not.toHaveBeenCalled();
  jest.advanceTimersByTime(400);
  scroll.onBeginDrag(at(0), context);
  expect(onDragStart).toHaveBeenCalledTimes(1);
});
