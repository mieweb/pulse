import { expect, it, jest } from '@jest/globals';
import type { ReactElement } from 'react';
import type { SharedValue } from 'react-native-reanimated';

import { ClipRow } from './clip-row';
import type { EditorClip } from './use-editor-draft';

const mockCleanups: (() => void)[] = [];
const mockJS: (() => void)[] = [];
function mockShared<T>(value: T) {
  return { get: () => value, set: (next: T) => (value = next) } as unknown as SharedValue<T>;
}
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useRef: (current: unknown) => ({ current }),
  useState: (init: () => unknown) => [init(), () => {}],
  useCallback: (fn: unknown) => fn,
  useEffect: (setup: () => (() => void) | undefined) => {
    const cleanup = setup();
    if (cleanup) mockCleanups.push(cleanup);
  },
}));
jest.mock('react-native', () => ({
  View: 'View',
  Dimensions: { get: () => ({ width: 375 }) },
  Platform: { select: () => ({}) },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('react-native-reanimated', () => ({
  View: 'View',
  ScrollView: 'ScrollView',
  useAnimatedRef: () => ({}),
  useAnimatedStyle: () => ({}),
  useScrollOffset: () => mockShared(0),
  useSharedValue: (value: unknown) => mockShared(value),
  useFrameCallback: () => {},
  useAnimatedScrollHandler: () => {},
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: () => void) => mockJS.push(fn),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
jest.mock('react-native-sortables', () => ({ Grid: 'Grid' }));
jest.mock('expo-image', () => ({}));
jest.mock('@/components/icon', () => ({}));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/utils/haptics', () => ({ haptics: { pickUp: () => {} } }));
jest.mock('./beat-badge', () => ({}));
jest.mock('./edit-cues', () => ({}));
jest.mock('./clip-tile', () => ({ TILE_HEIGHT: 46 }));
jest.mock('./timeline-strip', () => ({ RULER_HEIGHT: 20, STRIP_HEIGHT: 72 }));
jest.mock('./use-preview-transport', () => ({ Mode: { idle: 0 } }));

it('guards full screen from pickup through drop or cancellation and ignores a previous row after unmount', () => {
  const active = mockShared(false);
  const pause = jest.fn();
  const reorder = jest.fn();
  const mount = () => {
    const row = ClipRow({
      sideInset: 68,
      audioFor: () => 'on',
      clips: [{ id: 'a' }, { id: 'b' }] as EditorClip[],
      covers: new Map(),
      beatTitles: new Map(),
      values: {} as Parameters<typeof ClipRow>[0]['values'],
      layout: { starts: [0, 1000], totalMs: 2000 },
      selected: 0,
      snapTargets: [],
      reorderActive: active,
      onSelect: jest.fn(),
      onWarning: jest.fn(),
      onDragStart: jest.fn(),
      onScrubEnd: jest.fn(),
      onReorderStart: pause,
      onReorder: reorder,
    });
    type Grid = ReactElement<{
      onDragStart: (event: { key: string }) => void;
      onDragEnd: (drop: { data: { id: string }[]; key: string }) => void;
      onActiveItemDropped: (event: { key: string }) => void;
    }>;
    const strip: ReactElement<{
      children: ReactElement<{ children: Grid }>;
      style: { marginHorizontal: number };
      contentContainerStyle: [unknown, { paddingStart: number; paddingEnd: number }];
    }> = row.props.children[0];
    // Both gutters stay clear of the scroll view. Time zero and the end stay centered.
    const { paddingStart, paddingEnd } = strip.props.contentContainerStyle[1];
    expect(strip.props.style.marginHorizontal).toBe(68);
    expect(paddingStart + strip.props.style.marginHorizontal).toBe(375 / 2);
    // The last card's slot includes the same 8 pt gap as the first.
    expect(paddingEnd).toBe(paddingStart + 8);
    return strip.props.children.props.children.props;
  };
  const first = mount();
  const drop = { key: 'a', data: [{ id: 'b' }, { id: 'a' }] };
  first.onDragStart({ key: 'a' });
  expect(active.get()).toBe(true);
  expect(pause).not.toHaveBeenCalled();
  mockJS.shift()!();
  expect(pause).toHaveBeenCalledTimes(1);
  first.onDragEnd(drop);
  expect(reorder).toHaveBeenCalledWith(['b', 'a'], 'a');
  expect(active.get()).toBe(false);

  first.onDragStart({ key: 'b' });
  first.onActiveItemDropped({ key: 'a' });
  expect(active.get()).toBe(true);
  // Sortables routes touch cancellation and release through the same end and drop callbacks.
  first.onDragEnd({ ...drop, key: 'b' });
  first.onActiveItemDropped({ key: 'b' });
  expect(active.get()).toBe(false);
  first.onDragStart({ key: 'a' });
  mockCleanups.splice(0).forEach((cleanup) => cleanup());
  expect(active.get()).toBe(false);

  const second = mount();
  second.onDragStart({ key: 'a' });
  first.onDragEnd(drop);
  first.onActiveItemDropped({ key: 'a' });
  expect(active.get()).toBe(true);
  expect(reorder).toHaveBeenCalledTimes(2);
  mockJS.splice(0).forEach((run) => run());
  expect(pause).toHaveBeenCalledTimes(2);
});
