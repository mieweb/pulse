import { expect, it, jest } from '@jest/globals';
import { Children, type ReactElement } from 'react';
import type { SharedValue } from 'react-native-reanimated';

import type { EditorPeer, EditorPresence, PresenceTimeline } from './presence';
import { CardPresence, EditorAvatars, RulerPresence, SameBeatHint } from './presence-markers';

jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));
jest.mock('react-native', () => ({
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (s: unknown) => s },
}));
jest.mock('react-native-reanimated', () => ({}));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('./use-playhead-clip', () => ({
  usePlayheadClip: (_: unknown, _time: unknown, active: boolean) => (active ? 0 : -1),
}));

const clip = {
  id: 'clip',
  uri: 'local',
  edit: {
    startMs: 1000,
    endMs: 4000,
    speed: 1,
    muted: false,
    rotation: 0,
    flipped: false,
    crop: null,
  },
};
const timeline: PresenceTimeline = {
  clips: [clip],
  layout: { starts: [0], totalMs: 3000 },
  frameMs: [40],
};
const timeMs = {} as SharedValue<number>;
const maya: EditorPeer = {
  id: 'm',
  name: 'Maya',
  color: '#ffc078',
  initial: 'M',
  focus: { clipId: clip.id, sourceUri: clip.uri, sourceMs: 1600, activity: 'trimming' },
};
const other: EditorPeer = {
  ...maya,
  id: 'e',
  name: 'Eli',
  initial: 'E',
  focus: { activity: 'viewing' },
};
function room(...peers: EditorPeer[]): EditorPresence {
  return {
    subscribe: () => () => {},
    getSnapshot: () => peers,
    registerTimeline: () => () => {},
    setLocal: jest.fn(),
  };
}

it('offers a named Sharing shortcut only when other editors are present', () => {
  const onPress = jest.fn();
  expect(EditorAvatars({ presence: room(), disabled: false, onPress })).toBeNull();
  const button = EditorAvatars({ presence: room(maya, other), disabled: false, onPress })!;
  expect(button.props.accessibilityLabel).toBe('Here now, Maya, Eli');
  expect(button.props.accessibilityRole).toBe('button');
  button.props.onPress();
  expect(onPress).toHaveBeenCalledTimes(1);
});

it('keeps gestures on the timeline and limits hints to the paused beat', () => {
  const presence = room(maya, other);
  const props = { presence, timeline, timeMs };
  expect(SameBeatHint({ ...props, playing: false })?.props.children).toBe(
    'Maya is trimming this beat',
  );
  expect(SameBeatHint({ ...props, playing: true })?.props.accessible).toBe(false);
  expect(CardPresence({ presence, clip })?.props.pointerEvents).toBe('none');
  expect(CardPresence({ presence, clip: { ...clip, uri: 'replaced' } })).toBeNull();
  const pins = RulerPresence({ ...props, width: 390, zoom: timeMs });
  expect(pins.props.pointerEvents).toBe('none');
  const visible = Children.toArray(pins.props.children) as ReactElement<{ ms: number }>[];
  expect(visible.map((pin) => pin.props.ms)).toEqual([600]);
});
