import { expect, it, jest } from '@jest/globals';
import type { AccessibilityActionEvent, GestureResponderEvent, ViewProps } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import { FullScreenScrubber } from './full-screen-scrubber';

jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
  useRef: (current: unknown) => ({ current }),
  useState: () => [114, jest.fn()], // 100 points of travel plus the two thumb radii.
}));
jest.mock('react-native', () => ({
  I18nManager: { isRTL: false },
  StyleSheet: { create: (styles: unknown) => styles },
  View: 'View',
}));
jest.mock('react-native-reanimated', () => ({
  View: 'View',
  useAnimatedStyle: jest.fn(),
  useAnimatedProps: jest.fn(),
}));
jest.mock('./full-screen-jumps', () => ({ jumpActions: [] }));

function renderBar(disabled = false) {
  let active = true;
  const ctl = { beginPreviewScrub: jest.fn(), endPreviewScrub: jest.fn() };
  const set = jest.fn();
  const onJump = jest.fn();
  const bar = FullScreenScrubber({
    ctl,
    values: { timeMs: { get: () => 12_000, set } as unknown as SharedValue<number> },
    layout: { starts: [0], totalMs: 36_000 },
    targets: [],
    disabled,
    canAct: () => active,
    onScrub: jest.fn(),
    onJump,
    scrubberGestureExclusion: 'android-exclusion',
  });
  return {
    ...ctl,
    onJump,
    set,
    props: bar.props as ViewProps,
    focus: (value: boolean) => {
      active = value;
    },
  };
}

const drag = { nativeEvent: { locationX: 57 } } as GestureResponderEvent;
const adjust = (actionName: string) =>
  ({ nativeEvent: { actionName } }) as AccessibilityActionEvent;

it('reserves the Android Back area only while seeking is enabled', () => {
  expect(renderBar().props.children).toContain('android-exclusion');
  expect(renderBar(true).props.children).not.toContain('android-exclusion');
});

it('ignores queued touch and accessibility seeks once a reply opens', () => {
  const bar = renderBar();
  const { props } = bar;
  expect(props.onStartShouldSetResponder!(drag)).toBe(true);
  bar.focus(false);
  expect(props.onStartShouldSetResponder!(drag)).toBe(false);
  props.onResponderGrant!(drag);
  props.onResponderMove!(drag);
  props.onResponderRelease!(drag);
  props.onAccessibilityAction!(adjust('increment'));
  props.onAccessibilityAction!(adjust('nextBeat'));
  expect(bar.set).not.toHaveBeenCalled();
  expect(bar.beginPreviewScrub).not.toHaveBeenCalled();
  expect(bar.endPreviewScrub).not.toHaveBeenCalled();
  expect(bar.onJump).not.toHaveBeenCalled();
});

it.each(['onResponderRelease', 'onResponderTerminate'] as const)(
  'clears an interrupted drag on %s without moving the return time',
  (finish) => {
    const bar = renderBar();
    bar.props.onResponderGrant!(drag);
    expect(bar.set).toHaveBeenCalledWith(18_000);
    bar.focus(false);
    bar.props.onResponderMove!(drag);
    bar.props[finish]!(drag);
    expect(bar.set).toHaveBeenCalledTimes(1);
    expect(bar.endPreviewScrub).not.toHaveBeenCalled();
    bar.focus(true);
    bar.props.onAccessibilityAction!(adjust('increment'));
    expect(bar.endPreviewScrub).toHaveBeenCalledWith(13_000);
  },
);
