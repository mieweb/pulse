import { afterEach, expect, it, jest } from '@jest/globals';
import { AppState } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { focusAtPlayhead, type EditorPresence, type PresenceTimeline } from './presence';
import { EditorActivity, useEditorPresence } from './use-editor-presence';
import { Mode } from './use-preview-transport';

let mockRef: { current: unknown } | undefined;
const mockCleanups: (() => void)[] = [];
let mockAppState: (state: string) => void;
let mockStep: () => void;
function mockShared<T>(value: T) {
  return { get: () => value, set: (next: T) => (value = next) } as unknown as SharedValue<T>;
}
jest.mock('react', () => ({
  useRef: (current: unknown) => (mockRef ??= { current }),
  useCallback: (fn: unknown) => fn,
  useLayoutEffect: (fn: () => void | (() => void)) => {
    const cleanup = fn();
    if (cleanup) mockCleanups.push(cleanup);
  },
}));
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, fn: (s: string) => void) => {
      mockAppState = fn;
      return { remove: () => {} };
    },
  },
}));
jest.mock('react-native-reanimated', () => ({
  useSharedValue: mockShared,
  useAnimatedReaction: (
    read: () => unknown,
    react: (sample: unknown, previous: unknown) => void,
  ) => {
    let previous: unknown = null;
    mockStep = () => {
      const sample = read();
      react(sample, previous);
      previous = sample;
    };
  },
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: jest.fn((fn: (sample: unknown) => void, sample: unknown) => fn(sample)),
}));
jest.mock('./use-preview-transport', () => ({ Mode: { idle: 0, scrub: 1, trim: 2 } }));

const timeline: PresenceTimeline = {
  clips: [
    {
      id: 'clip',
      uri: 'file://shot',
      edit: {
        startMs: 0,
        endMs: 3000,
        speed: 1,
        rotation: 0,
        flipped: false,
        muted: false,
        crop: null,
      },
    },
  ],
  layout: { starts: [0], totalMs: 3000 },
  frameMs: [40],
};
function adapter() {
  const port: EditorPresence = {
    subscribe: () => () => {},
    getSnapshot: () => [],
    setLocal: jest.fn(),
    registerTimeline: jest.fn(() => () => {}),
  };
  return port;
}
afterEach(() => {
  mockCleanups.splice(0).forEach((cleanup) => cleanup());
  AppState.currentState = 'active';
  jest.mocked(scheduleOnRN).mockClear();
  mockRef = undefined;
  jest.useRealTimers();
});

function playheadValues() {
  return {
    mode: mockShared<number>(0),
    timeMs: mockShared(300),
    trimTarget: mockShared(0),
    playing: mockShared(false),
    recordingEnd: mockShared<number | null>(null),
    totalMs: mockShared(3000),
    covered: mockShared(0),
  };
}

it('keeps project and transcript edits independent of the underlying playhead, including auditions', () => {
  const presence = adapter();
  const values = playheadValues();
  EditorActivity({ local: { presence, timeline, activity: 'project', trimmingId: null }, values });
  expect(presence.setLocal).toHaveBeenLastCalledWith({ activity: 'editing' });
  values.playing.set(true);
  values.timeMs.set(2400);
  mockStep();
  expect(presence.setLocal).toHaveBeenLastCalledWith({ activity: 'editing' });
});

it('attributes a selected caption to its own beat after the playhead moves away', () => {
  const presence = adapter();
  const values = playheadValues();
  const selected = { ...timeline.clips[0], id: 'selected', uri: 'file://other' };
  const both = {
    clips: [...timeline.clips, selected],
    layout: { starts: [0, 3000], totalMs: 6000 },
    frameMs: [40, 40],
  };
  EditorActivity({
    local: { presence, timeline: both, activity: 'captions', trimmingId: null },
    targetId: selected.id,
    values,
  });
  expect(presence.setLocal).toHaveBeenLastCalledWith({
    activity: 'captions',
    clipId: selected.id,
    sourceUri: selected.uri,
  });
  values.mode.set(Mode.scrub);
  mockStep();
  expect(presence.setLocal).toHaveBeenLastCalledWith(
    expect.objectContaining({
      activity: 'scrubbing',
      clipId: 'clip',
      sourceMs: 300,
    }),
  );
  values.timeMs.set(3500);
  values.mode.set(Mode.idle);
  mockStep();
  expect(presence.setLocal).toHaveBeenLastCalledWith({
    activity: 'captions',
    clipId: selected.id,
    sourceUri: selected.uri,
    sourceMs: 500,
  });
});

it('samples motion at 5 Hz, sends final positions immediately and clears on background or blur', () => {
  jest.useFakeTimers();
  const presence = adapter();
  const values = playheadValues();
  EditorActivity({ local: { presence, timeline, activity: 'viewing', trimmingId: null }, values });
  const expectSample = (activity: string, sourceMs: number) =>
    expect(presence.setLocal).toHaveBeenLastCalledWith(
      expect.objectContaining({ activity, sourceMs }),
    );
  expectSample('viewing', 300);
  values.playing.set(true);
  mockStep();
  values.timeMs.set(400);
  jest.advanceTimersByTime(100);
  mockStep();
  expectSample('playing', 300);
  values.timeMs.set(500);
  jest.advanceTimersByTime(100);
  mockStep();
  expectSample('playing', 500);
  values.playing.set(false);
  values.mode.set(Mode.scrub);
  values.timeMs.set(1300);
  mockStep();
  expectSample('scrubbing', 1300);
  values.mode.set(Mode.idle);
  values.timeMs.set(1400);
  mockStep();
  expectSample('viewing', 1400);
  AppState.currentState = 'background';
  mockAppState('background');
  mockStep();
  expect(presence.setLocal).toHaveBeenLastCalledWith(null);
  AppState.currentState = 'active';
  mockAppState('active');
  expectSample('viewing', 1400);
  mockCleanups.splice(0).forEach((cleanup) => cleanup());
  mockStep();
  expect(presence.setLocal).toHaveBeenLastCalledWith(null);
});

it.each([
  { mode: Mode.scrub, activity: 'scrubbing', target: 'timeMs' as const },
  { mode: Mode.trim, activity: 'trimming', target: 'trimTarget' as const },
])(
  'publishes the latest held $activity position when the sample window ends',
  ({ mode, activity, target }) => {
    jest.useFakeTimers();
    const presence = adapter();
    const values = playheadValues();
    EditorActivity({
      local: { presence, timeline, activity: 'viewing', trimmingId: 'clip' },
      values,
    });
    values.mode.set(mode);
    values[target].set(400);
    mockStep();
    for (let ms = 1; ms <= 100; ms++) {
      jest.advanceTimersByTime(1);
      values[target].set(400 + ms);
      mockStep();
    }
    jest.advanceTimersByTime(99);
    expect(scheduleOnRN).toHaveBeenCalledTimes(2);
    expect(presence.setLocal).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1);
    expect(presence.setLocal).toHaveBeenLastCalledWith(
      expect.objectContaining({ activity, sourceMs: 500 }),
    );
    values[target].set(700);
    mockStep();
    jest.advanceTimersByTime(1000);
    expect(presence.setLocal).toHaveBeenCalledTimes(4);
    expect(presence.setLocal).toHaveBeenLastCalledWith(
      expect.objectContaining({ activity, sourceMs: 700 }),
    );
    expect(jest.getTimerCount()).toBe(0);
  },
);

it('throttles the narration clock over a held photo and sends the stop and next seek immediately', () => {
  jest.useFakeTimers();
  const presence = adapter();
  const values = playheadValues();
  EditorActivity({ local: { presence, timeline, activity: 'editing', trimmingId: null }, values });
  values.recordingEnd.set(3000);
  mockStep();
  // The recording clock advances even while playback is paused and the transport is idle.
  for (let ms = 1; ms <= 100; ms++) {
    jest.advanceTimersByTime(1);
    values.timeMs.set(300 + ms);
    mockStep();
  }
  expect(scheduleOnRN).toHaveBeenCalledTimes(2);
  expect(presence.setLocal).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(100);
  expect(presence.setLocal).toHaveBeenLastCalledWith(
    expect.objectContaining({ activity: 'editing', sourceMs: 400 }),
  );
  values.timeMs.set(500);
  mockStep();
  expect(jest.getTimerCount()).toBe(1);
  values.timeMs.set(520);
  values.recordingEnd.set(null);
  mockStep();
  expect(jest.getTimerCount()).toBe(0);
  expect(presence.setLocal).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMs: 520 }));
  values.timeMs.set(1500);
  mockStep();
  expect(presence.setLocal).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMs: 1500 }));
});

it.each(['release', 'background', 'unmount'])('cancels a pending scrub on %s', (end) => {
  jest.useFakeTimers();
  const presence = adapter();
  const values = playheadValues();
  EditorActivity({ local: { presence, timeline, activity: 'viewing', trimmingId: null }, values });
  values.mode.set(Mode.scrub);
  mockStep();
  values.timeMs.set(1200);
  mockStep();
  expect(jest.getTimerCount()).toBe(1);
  if (end === 'release') {
    values.timeMs.set(1400);
    values.mode.set(Mode.idle);
    mockStep();
  } else if (end === 'background') {
    AppState.currentState = 'background';
    mockAppState('background');
  } else mockCleanups.splice(0).forEach((cleanup) => cleanup());
  expect(jest.getTimerCount()).toBe(0);
  jest.advanceTimersByTime(1000);
  expect(presence.setLocal).toHaveBeenCalledTimes(3);
  expect(presence.setLocal).toHaveBeenLastCalledWith(
    end === 'release' ? expect.objectContaining({ activity: 'viewing', sourceMs: 1400 }) : null,
  );
});

it('only a requested jump seeks once on return, after rechecking the timeline and clearing a held projection', () => {
  const presence = adapter();
  const ctl = { pause: jest.fn<() => void>(), seekTo: jest.fn<(ms: number) => void>() };
  const keep = { current: { id: 'clip', sourceMs: 500, until: Infinity, placedMs: null } };
  const focus = focusAtPlayhead(timeline, 'viewing', 1000, null);
  function render(focused: boolean, current = timeline) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Exercise the hook across modal transitions.
    return useEditorPresence(presence, current, focused, 'viewing', null, ctl, keep);
  }
  expect(render(false)).toBeNull();
  const [port] = jest.mocked(presence.registerTimeline).mock.calls[0];
  expect(port.sourceUri('clip')).toBe('file://shot');
  expect(port.resolve(focus)).toBe(1000);
  expect(ctl.seekTo).not.toHaveBeenCalled();
  port.jump(focus);
  expect(ctl.seekTo).not.toHaveBeenCalled();
  render(true);
  render(false);
  render(true);
  expect(ctl.seekTo).toHaveBeenCalledTimes(1);
  expect(ctl.seekTo).toHaveBeenLastCalledWith(1000);
  expect(keep.current).toBeNull();
  expect(ctl.pause).toHaveBeenCalledTimes(1);
  render(false);
  port.jump(focus);
  render(true, { ...timeline, clips: [] });
  render(true);
  expect(ctl.seekTo).toHaveBeenCalledTimes(1);
});
