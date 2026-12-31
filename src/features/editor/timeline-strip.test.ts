import { afterEach, expect, it, jest } from '@jest/globals';
import type { Gesture } from 'react-native-gesture-handler';
import type { SharedValue } from 'react-native-reanimated';

import { RULER_HEIGHT, TimelineStrip } from './timeline-strip';
import { DP_PER_MS } from './timeline-geometry';

// Exercise the strip's actual gesture callbacks with native offsets and a controlled clock.
type ScrollHandlers = Record<
  'onBeginDrag' | 'onScroll' | 'onEndDrag' | 'onMomentumEnd',
  (
    event: {
      contentOffset: { x: number };
      velocity?: { x: number };
      targetContentOffset?: { x: number };
    },
    context: object,
  ) => void
>;
let mockScroll: ScrollHandlers;
let mockFrame: () => void;
const mockScrollTo = jest.fn();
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
  scrollTo: (...args: unknown[]) => mockScrollTo(...args),
  useFrameCallback: (callback: () => void) => (mockFrame = callback),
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
jest.mock('./clip-tile', () => ({ TILE_HEIGHT: 88, TILE_GAP: 2, WAVE_TOP: 48 }));
jest.mock('./filmstrip', () => ({
  useFrames: () => 0,
  anyFrame: () => null,
  tileWidth: () => 36,
  frameStep: () => 1000,
  frameTimes: () => [],
  nearHeldFrameMs: () => undefined,
  framesOf: () => ({ times: [], images: [] }),
}));
jest.mock('./timeline-canvas', () => ({ useCovers: () => [] }));
jest.mock('./timeline-speaker', () => ({}));
jest.mock('./use-preview-transport', () => ({ Mode: { idle: 0, scrub: 1, trim: 2 } }));

type Props = Parameters<typeof TimelineStrip>[0];
function mount(platform = 'android', snapTargets: number[] = [], overrides: Partial<Props> = {}) {
  jest.useFakeTimers();
  jest.requireMock<{ Platform: { OS: string } }>('react-native').Platform.OS = platform;
  mockScrollTo.mockClear();
  const timeMs = mockShared(0);
  const onDragStart = jest.fn();
  const onScrubEnd = jest.fn();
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
    snapTargets,
    onDragStart,
    onScrubEnd,
    ...overrides,
  };
  const strip = TimelineStrip(props as Props);
  const pinch: ReturnType<typeof Gesture.Pinch> = strip.props.gesture.gestures[0];
  const tap: ReturnType<typeof Gesture.Tap> = strip.props.gesture.gestures[1];
  return {
    timeMs,
    onDragStart,
    onScrubEnd,
    pinch: pinch.handlers,
    tap: tap.handlers,
    scroll: mockScroll,
  };
}

afterEach(() => {
  jest.useRealTimers();
});

const at = (ms: number) => ({ contentOffset: { x: ms * DP_PER_MS } });
function frames(count: number) {
  for (let i = 0; i < count; i++) {
    jest.advanceTimersByTime(16);
    mockFrame();
  }
}
function fling(scroll: ScrollHandlers) {
  const context = {};
  scroll.onBeginDrag(at(0), context);
  scroll.onEndDrag({ ...at(1000), velocity: { x: 1 } }, context);
  return context;
}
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
const tapEvent = { ...touch, x: 50, y: 50, absoluteX: 50, absoluteY: 50 };

it('opens the lesson only from a warning, leaving the playhead, picture and speaker independent', () => {
  const onWarning = jest.fn();
  const onTap = jest.fn();
  const onClipMute = jest.fn();
  const clips = ['short', 'long'].map((id) => ({
    id,
    uri: id,
    merge: {},
    edit: { speed: 1, startMs: 0, endMs: 12000 },
  })) as Props['clips'];
  const { tap, timeMs } = mount('ios', [], {
    clips,
    covers: new Map(),
    peaks: new Map(),
    beatTitles: new Map(),
    layout: { starts: [0, 2000], totalMs: 14000 },
    tutorCues: new Map([['long', { hook: false, warning: 'long' }]]),
    audioFor: () => 'on',
    onTap,
    onWarning,
    onClipMute,
  });
  const press = (x: number, y: number, success = true) => {
    const event = { ...tapEvent, x: 375 / 2 + x, y: y + RULER_HEIGHT };
    tap.onBegin!(event);
    tap.onEnd!(event, success);
  };
  const start = 2000 * DP_PER_MS;
  press(start + 20, 12);
  expect(onWarning).toHaveBeenCalledTimes(1);
  expect(timeMs.get()).toBe(0);
  expect(onTap).not.toHaveBeenCalled();
  press(start + 20, 12, false);
  press(20, 12);
  press(start + 50, 12);
  press(start + 20, 62);
  expect(onTap).toHaveBeenCalledTimes(2);
  expect(onClipMute).toHaveBeenCalledWith(clips[1]);
  expect(onWarning).toHaveBeenCalledTimes(1);
});

it('keeps momentum and the next swipe when one finger lifts without pinching', () => {
  const { timeMs, onDragStart, onScrubEnd, pinch, scroll } = mount();
  const context = fling(scroll);
  pinch.onFinalize?.(touch, false);
  jest.advanceTimersByTime(16);
  scroll.onScroll(at(2000), context);
  expect(timeMs.get()).toBe(2000);
  scroll.onMomentumEnd(at(2500), context);
  frames(3);
  expect(onScrubEnd).toHaveBeenCalledWith(2500);
  scroll.onBeginDrag(at(2500), context);
  expect(onDragStart).toHaveBeenCalledTimes(2);
});

it('keeps following an Android fling after an early end, even within a snap target', () => {
  const { timeMs, onScrubEnd, scroll } = mount('android', [3000]);
  const context = fling(scroll);
  scroll.onMomentumEnd(at(2000), context);
  frames(2);
  scroll.onScroll(at(2900), context);
  frames(2);
  expect(timeMs.get()).toBe(3000);
  scroll.onScroll(at(2950), context);
  frames(2);
  expect(onScrubEnd).not.toHaveBeenCalled();
  expect(mockScrollTo).not.toHaveBeenCalled();
  scroll.onScroll(at(2950), context); // A repeated offset is still at rest.
  frames(1);
  expect(onScrubEnd.mock.calls).toEqual([[3000]]);
  scroll.onMomentumEnd(at(2950), context);
  frames(1);
  expect(mockScrollTo).toHaveBeenCalledTimes(1);
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
});

it('cancels a pending end on re-grab and finishes once at the new direct release', () => {
  const { onDragStart, onScrubEnd, tap, scroll } = mount();
  const context = fling(scroll);
  scroll.onMomentumEnd(at(2500), context);
  frames(2);
  tap.onBegin!(tapEvent);
  frames(1);
  scroll.onBeginDrag(at(2500), context);
  frames(4);
  expect(onScrubEnd).not.toHaveBeenCalled();
  expect(onDragStart).toHaveBeenCalledTimes(1);
  scroll.onEndDrag(at(0), context);
  expect(onScrubEnd.mock.calls).toEqual([[0]]);
  scroll.onMomentumEnd(at(0), context);
  frames(4);
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
});

it('settles a tap that stops a fling even if Android cancels the momentum end', () => {
  const { onScrubEnd, tap, scroll } = mount();
  const context = fling(scroll);
  scroll.onScroll(at(2200), context);
  tap.onBegin!(tapEvent);
  tap.onEnd!(tapEvent, true);
  frames(3);
  expect(onScrubEnd.mock.calls).toEqual([[2200]]);
  scroll.onMomentumEnd(at(2200), context);
  frames(3);
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
});

it('ends a pending fling once when a pinch takes over', () => {
  const { onScrubEnd, pinch, scroll } = mount();
  const context = fling(scroll);
  scroll.onMomentumEnd(at(2500), context);
  frames(1);
  pinch.onStart!({ ...touch, state: 4, numberOfPointers: 2 });
  expect(onScrubEnd.mock.calls).toEqual([[2500]]);
  scroll.onScroll(at(3000), context);
  frames(4);
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
  expect(mockScrollTo).not.toHaveBeenCalled();
});

it('finishes immediately at the iOS momentum end', () => {
  const { onScrubEnd, scroll } = mount('ios');
  const context = {};
  scroll.onBeginDrag(at(0), context);
  scroll.onEndDrag({ ...at(1000), targetContentOffset: at(2500).contentOffset }, context);
  expect(onScrubEnd).not.toHaveBeenCalled();
  scroll.onMomentumEnd(at(2500), context);
  expect(onScrubEnd.mock.calls).toEqual([[2500]]);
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
