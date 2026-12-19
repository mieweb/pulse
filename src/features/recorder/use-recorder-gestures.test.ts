import { expect, it, jest } from '@jest/globals';
import type { PanGesture, TapGesture } from 'react-native-gesture-handler';
import { makeMutable } from 'react-native-reanimated';

import { TOUCH_HOLD_MS } from './recording-hold';
import { useRecorderGestures } from './use-recorder-gestures';

// Follow the callout tests: run the callbacks on the actual composed RNGH recognizers.
jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
jest.mock('react', () => ({
  useMemo: (create: () => unknown) => create(),
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
  useRef: (current: unknown) => ({ current }),
}));
function mockShared(value: unknown) {
  return { get: () => value, set: (next: unknown) => (value = next) };
}
jest.mock('react-native-reanimated', () => ({
  useSharedValue: mockShared,
  makeMutable: mockShared,
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (callback: () => void) => callback(),
}));
jest.mock('@/utils/haptics', () => ({ haptics: { pickUp: jest.fn() } }));

const event = {
  handlerTag: 1,
  state: 4,
  oldState: 2,
  numberOfPointers: 1,
  pointerType: 0,
  x: 0,
  y: 0,
  absoluteX: 0,
  absoluteY: 0,
  translationX: 0,
  translationY: -180,
  velocityX: 0,
  velocityY: 0,
} as const;

function useShutter(recording = false) {
  const actions = {
    onPhoto: jest.fn(),
    onStop: jest.fn(),
    onHoldStart: jest.fn(),
    onHoldEnd: jest.fn(),
  };
  const recordingShown = makeMutable(recording);
  const { buttonGesture, zoomSv, holdActive } = useRecorderGestures({
    ...actions,
    recordingShown,
    enabled: true,
    shutterEnabled: true,
    onFocus: jest.fn(),
    neutralZoom: 1,
    minZoom: 1,
    maxZoom: 4,
  });
  const [pan, tap] = buttonGesture.toGestureArray() as [PanGesture, TapGesture];
  expect(pan.config.activateAfterLongPress).toBe(TOUCH_HOLD_MS);
  expect(tap.config.maxDurationMs).toBe(TOUCH_HOLD_MS);
  pan.handlers.onBegin!(event);
  return { ...actions, recordingShown, zoomSv, holdActive, pan: pan.handlers, tap: tap.handlers };
}

it('takes a photo on a short tap without ever showing a recording', () => {
  const shutter = useShutter();
  shutter.pan.onFinalize!(event, false);
  shutter.tap.onEnd!(event, true);
  expect(shutter.onPhoto).toHaveBeenCalledTimes(1);
  expect(shutter.onHoldStart).not.toHaveBeenCalled();
  expect(shutter.recordingShown.get()).toBe(false);
});

it.each([true, false])(
  'a hold zooms and finishes once on release or cancellation (%s)',
  (success) => {
    const shutter = useShutter();
    shutter.pan.onStart!(event);
    shutter.tap.onEnd!(event, false);
    expect(shutter.onHoldStart).toHaveBeenCalledTimes(1);
    expect(shutter.recordingShown.get()).toBe(true);
    expect(shutter.holdActive.get()).toBe(true);
    shutter.pan.onUpdate!(event);
    expect(shutter.zoomSv.get()).toBe(2);
    shutter.pan.onFinalize!(event, success);
    expect(shutter.onHoldEnd).toHaveBeenCalledTimes(1);
    expect(shutter.onPhoto).not.toHaveBeenCalled();
    expect(shutter.recordingShown.get()).toBe(false);
    expect(shutter.holdActive.get()).toBe(false);
  },
);

it('dragging during hands-free video only zooms, then a tap stops it', () => {
  const shutter = useShutter(true);
  shutter.pan.onStart!(event);
  shutter.pan.onUpdate!(event);
  shutter.pan.onFinalize!(event, true);
  expect(shutter.zoomSv.get()).toBe(2);
  expect(shutter.onHoldStart).not.toHaveBeenCalled();
  expect(shutter.onHoldEnd).not.toHaveBeenCalled();
  expect(shutter.recordingShown.get()).toBe(true);
  shutter.pan.onBegin!(event);
  shutter.tap.onEnd!(event, true);
  expect(shutter.onStop).toHaveBeenCalledTimes(1);
  expect(shutter.onPhoto).not.toHaveBeenCalled();
});

it('does not turn a stop tap into a photo when capture is interrupted under the finger', () => {
  const shutter = useShutter(true);
  shutter.recordingShown.set(false);
  shutter.tap.onEnd!(event, true);
  expect(shutter.onPhoto).not.toHaveBeenCalled();
  expect(shutter.onStop).not.toHaveBeenCalled();
});
