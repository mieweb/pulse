import { expect, it, jest } from '@jest/globals';
import { Gesture, type PanGesture, type TapGesture } from 'react-native-gesture-handler';
import { makeMutable } from 'react-native-reanimated';

import { outlineGeometry } from './callout-geometry';
import type { PreparedCallout } from './overlay-callout';
import { useCalloutGesture } from './use-callout-gesture';

jest.mock('react-native-gesture-handler', () => ({
  Gesture: jest.requireActual<{ GestureObjects: unknown }>(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects',
  ).GestureObjects,
}));
jest.mock('react', () => ({
  useMemo: (create: () => unknown) => create(),
  useLayoutEffect: () => {},
  useState: (initial: unknown) => [initial, jest.fn()],
}));
function mockShared(value: unknown) {
  return { get: () => value, set: (next: unknown) => (value = next) };
}
jest.mock('react-native-reanimated', () => ({
  useSharedValue: mockShared,
  makeMutable: mockShared,
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

const motion = {
  handlerTag: 1,
  state: 4,
  oldState: 2,
  numberOfPointers: 1,
  pointerType: 0,
  x: 100,
  y: 150,
  absoluteX: 200,
  absoluteY: 300,
  translationX: 40,
  translationY: -60,
  velocityX: 0,
  velocityY: 0,
} as const;

function useZoomedCallout() {
  const circle = {
    id: 'circle',
    x: 0.5,
    y: 0.5,
    startMs: 0,
    endMs: 1000,
    body: { type: 'circle' },
    hit: outlineGeometry('circle', 200, 300, 400, 600, 1),
  } as PreparedCallout;
  const interaction = {
    pickUp: jest.fn(),
    move: jest.fn(),
    select: jest.fn(),
    tapPicture: jest.fn(),
  };
  const multiTouch = makeMutable(false);
  const { gesture, live } = useCalloutGesture(
    [circle],
    makeMutable(50),
    200,
    300,
    0.5,
    interaction,
    {
      pinch: Gesture.Pinch(),
      pan: Gesture.Pan(),
      multiTouch,
      scale: 2,
    },
  );
  const [pan, tap] = gesture.toGestureArray() as [PanGesture, TapGesture];
  const manager = {
    handlerTag: 1,
    begin: jest.fn(),
    activate: jest.fn(),
    fail: jest.fn(),
    end: jest.fn(),
  };
  const down = (x: number) => {
    const touches = [{ x, y: motion.y, absoluteX: x * 2, absoluteY: motion.absoluteY, id: 0 }];
    pan.handlers.onTouchesDown!(
      { ...motion, numberOfTouches: 1, eventType: 1, allTouches: touches, changedTouches: touches },
      manager,
    );
  };
  return { interaction, multiTouch, live, pan: pan.handlers, tap: tap.handlers, down, manager };
}

it('moves a spotlight by the same screen distance as the finger at 2×', () => {
  const { pan, live, down, interaction } = useZoomedCallout();
  down(100);
  pan.onStart!(motion);
  pan.onUpdate!(motion);
  expect(live.get()).toEqual({ id: 'circle', x: 0.6, y: 0.4 });
  pan.onEnd!(motion, true);
  expect(interaction.move).toHaveBeenCalledWith('circle', 0.6, 0.4);
});

it('drops the in-progress edit and suppresses a tap when a second finger starts a pinch', () => {
  const { pan, tap, live, multiTouch, down, interaction } = useZoomedCallout();
  down(100);
  pan.onStart!(motion);
  pan.onUpdate!(motion);
  expect(live.get()).not.toBeNull();
  // The parent stage sees the second finger even if it landed outside the callout view.
  multiTouch.set(true);
  pan.onEnd!(motion, true);
  pan.onFinalize!(motion, true);
  tap.onEnd!(motion, true);
  expect(live.get()).toBeNull();
  expect(interaction.move).not.toHaveBeenCalled();
  expect(interaction.select).not.toHaveBeenCalled();
  expect(interaction.tapPicture).not.toHaveBeenCalled();
});

it('releases a touch outside the scaled spotlight and its 12dp margin for preview panning', () => {
  const { down, manager, interaction } = useZoomedCallout();
  // Its local center is 100 and its radius is 20. This touch is 22 screen dp beyond the edge.
  down(131);
  expect(manager.fail).toHaveBeenCalledTimes(1);
  expect(interaction.pickUp).not.toHaveBeenCalled();
});
