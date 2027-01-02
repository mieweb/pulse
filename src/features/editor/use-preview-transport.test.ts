import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { PreviewStatus, PulsePreviewRef } from '@mieweb/pulse-editor';

type ScrollSample = {
  contentOffset: { x: number };
  targetContentOffset?: { x: number };
  velocity?: { x: number };
};
type ScrollHandlers = Record<
  'onBeginDrag' | 'onScroll' | 'onEndDrag' | 'onMomentumEnd',
  (sample: ScrollSample, context: { coasting?: boolean }) => void
>;
let mockFrame: () => void;
const mockScrollHandlers = jest.fn<(handlers: ScrollHandlers) => void>();

// Exercise the controller with controlled native completions. Only the lifecycle tests
// mount the effects and deliver AppState events.
let mockMountEffects = false;
let mockOnAppState: ((state: string) => void) | undefined;
let mockCleanup: (() => void) | undefined;
jest.mock('react', () => ({
  useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: (effect: () => void | (() => void)) => {
    if (mockMountEffects) mockCleanup = effect() || undefined;
  },
}));
jest.mock('react-native-reanimated', () => ({
  useSharedValue: (initial: unknown) => {
    let value = initial;
    return {
      get: () => value,
      set: (next: unknown) => {
        value = next;
      },
    };
  },
  useFrameCallback: (frame: () => void) => (mockFrame = frame),
  useAnimatedScrollHandler: (handlers: ScrollHandlers) => mockScrollHandlers(handlers),
}));
// Android's seeks unless a test says otherwise (iOS lands on the exact time asked for).
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, handler: (state: string) => void) => {
      mockOnAppState = handler;
      return { remove: () => (mockOnAppState = undefined) };
    },
  },
  Platform: { OS: 'android' },
}));
const mockPlatform = jest.requireMock<{ Platform: { OS: string } }>('react-native').Platform;
jest.mock('react-native-worklets', () => ({ scheduleOnRN: () => {} }));
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('@/utils/audio-session', () => ({ claimAudioSession: () => {} }));

/* eslint-disable import/first -- controller imports follow native stand-ins */
import { snapPlayhead } from './timeline-geometry';
import { usePlayheadScroll } from './use-playhead-scroll';
import { Mode, previewBuildFailed, usePreviewTransport } from './use-preview-transport';
/* eslint-enable import/first */

function gate() {
  let resolve!: (ms: number) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<number>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const ready = (durationMs: number): PreviewStatus => ({
  durationMs,
  clipStartsMs: [0],
  ready: true,
});
const drain = async () => {
  // Let the native promise's success/error handler and queued-seek continuation both run.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};
function preview(...landings: ReturnType<typeof gate>[]) {
  const seek = jest.fn<(ms: number) => Promise<number>>();
  for (const landing of landings) seek.mockImplementationOnce(() => landing.promise);
  seek.mockImplementation(async (ms) => ms);
  const ref: PulsePreviewRef = {
    name: 'PulsePreview',
    equals: () => false,
    dispose: () => {},
    clips: [],
    automaticPictureInPicture: false,
    options: {
      width: 1080,
      height: 1920,
      fps: 30,
      bitrate: 5000000,
      audio: { sampleRate: 48000, channels: 2 },
    },
    onTime: () => {},
    onStatus: () => {},
    prepareVoiceover: async () => {},
    startVoiceover: async () => 0,
    stopVoiceover: async () => {
      throw new Error('No microphone take in transport tests');
    },
    cancelVoiceover: () => {},
    seek,
    play: jest.fn(),
    pause: jest.fn(),
    setScrubbing: jest.fn(),
    setPlaybackRate: jest.fn(),
    snapshot: async () => '',
    stats: () => ({
      firstFrameMs: -1,
      lastSeekMs: -1,
      lastSwapMs: -1,
      framesShown: 0,
      framesDropped: 0,
    }),
  };
  return { ref, seek };
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  mockMountEffects = false;
  mockCleanup?.();
  mockCleanup = undefined;
  jest.clearAllTimers();
  jest.useRealTimers();
  mockPlatform.OS = 'android';
});

describe('editor Picture in Picture handoff', () => {
  beforeEach(() => {
    mockPlatform.OS = 'ios';
    mockMountEffects = true;
  });

  it('lets AVKit take an already playing preview and keeps a native pause on return', () => {
    const { ref } = preview();
    const { ctl, pictureInPicture } = usePreviewTransport(false, true, 1.5, true);
    expect(pictureInPicture).toBe(true);
    ctl.onReady(ref);
    ctl.onTime(2000, true);
    ctl.startHold();
    mockOnAppState!('inactive');
    expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(1.5);
    mockOnAppState!('background');
    expect(ref.pause).not.toHaveBeenCalled();
    ctl.onTime(6500, false);
    mockOnAppState!('active');
    expect(ref.play).not.toHaveBeenCalled();
    expect(ctl.getPlayheadMs()).toBe(6500);
    mockCleanup!();
    expect(mockOnAppState).toBeUndefined();
    expect(ref.pause).toHaveBeenCalledTimes(1);
  });

  it('does not turn a hold from pause into background playback', () => {
    const { ctl } = usePreviewTransport(false, true, 1, true);
    const { ref } = preview();
    ctl.onReady(ref);
    ctl.setTotal(10000);
    ctl.startHold();
    ctl.onTime(2200, true);
    mockOnAppState!('inactive');
    expect(ref.pause).toHaveBeenCalled();
    expect(ctl.holdStart).toBeNull();
  });

  it('cancels a pending restart when backgrounded mid-seek', async () => {
    const landing = gate();
    const { ref } = preview(landing);
    const { ctl } = usePreviewTransport(false, true, 1, true);
    ctl.onReady(ref);
    ctl.setTotal(10000);
    ctl.onTime(1000, true);
    ctl.jumpPreviewTo(4000);
    mockOnAppState!('inactive');
    landing.resolve(4000);
    await drain();
    expect(ref.play).not.toHaveBeenCalled();
  });

  it('pauses without shell support and never opts in while recording or off screen', () => {
    expect(usePreviewTransport(true, true, 1, true).pictureInPicture).toBe(false);
    expect(usePreviewTransport(false, false, 1, true).pictureInPicture).toBe(false);
    const { ctl, pictureInPicture } = usePreviewTransport();
    expect(pictureInPicture).toBe(false);
    const { ref } = preview();
    ctl.onReady(ref);
    ctl.onTime(1000, true);
    mockOnAppState!('inactive');
    expect(ref.pause).toHaveBeenCalled();
  });
});

it('on iOS, snapshots the visible playhead between native playback reports', async () => {
  mockPlatform.OS = 'ios';
  const { ctl, values } = usePreviewTransport();
  ctl.onReady(preview().ref);
  ctl.setTotal(10000);
  ctl.onTime(4000, true);
  // The UI frame advances the ruler between native reports without updating JS lastMs.
  values.timeMs.set(4072.375);
  expect(ctl.lastMs).toBe(4000);
  expect(ctl.getPlayheadMs()).toBe(4072.375);
  ctl.onTime(4075, false);
  expect(ctl.getPlayheadMs()).toBe(4075);
  await expect(ctl.pauseAtFrame()).resolves.toBe(4075);
});

it('on Android, waits for a changed player position across a delayed start and a rate change', () => {
  const { ctl, values } = usePreviewTransport();
  ctl.setTotal(10000);
  const write = jest.spyOn(values.timeMs, 'set');
  ctl.onTime(4000, true);
  mockFrame();
  expect(ctl.getPlayheadMs()).toBe(4000);
  jest.advanceTimersByTime(125);
  mockFrame();
  ctl.onTime(4000, true);
  mockFrame();
  expect(write).toHaveBeenCalledTimes(1);
  ctl.selectRate(2);
  jest.advanceTimersByTime(100);
  mockFrame();
  expect(ctl.getPlayheadMs()).toBe(4000);
  // The native position already includes the chosen speed. Frames between reports hold it.
  ctl.onTime(4052, true);
  mockFrame();
  jest.advanceTimersByTime(20);
  mockFrame();
  expect(ctl.getPlayheadMs()).toBe(4052);
  expect(write).toHaveBeenCalledTimes(2);
  ctl.onTime(4052, false);
  expect(ctl.playing).toBe(false);
});

it('captures a coasting playhead without waiting for the native preview to be ready', () => {
  const { ctl, values } = usePreviewTransport();
  ctl.setTotal(10000);
  ctl.beginDrag();
  values.mode.set(Mode.scrub);
  values.timeMs.set(4050);
  expect(ctl.pauseAtPlayhead()).toBe(4050);
  expect(values.mode.get()).toBe(Mode.idle);
  expect(ctl.dragging).toBe(false);
  ctl.onTarget(4200);
  ctl.endScrub(4300);
  expect(ctl.getPlayheadMs()).toBe(4050);
});

describe('pausing at the title card frame', () => {
  function useTestEditor(...landings: ReturnType<typeof gate>[]) {
    const native = preview(...landings);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(10000);
    return { ctl, values, ...native };
  }

  it('keeps the first frame without a redundant seek', async () => {
    const { ctl, seek } = useTestEditor();
    await expect(ctl.pauseAtFrame()).resolves.toBe(0);
    expect(seek).not.toHaveBeenCalled();
  });

  it('saves the exact iOS scrub target even while an earlier frame is still decoding', async () => {
    mockPlatform.OS = 'ios';
    const older = gate();
    const { ctl, seek } = useTestEditor(older);
    ctl.beginDrag();
    ctl.onTarget(1000);
    ctl.endScrub(9333.333);
    await expect(ctl.pauseAtFrame()).resolves.toBe(9333.333);
    older.resolve(1000);
    await drain();
    expect(seek.mock.calls).toEqual([[1000], [9333.333]]);
  });

  it('settles the exact playhead at the tap during iOS playback', async () => {
    mockPlatform.OS = 'ios';
    const { ctl, values, ref, seek } = useTestEditor();
    ctl.onTime(4000, true);
    values.timeMs.set(4072.375);
    const frame = ctl.pauseAtFrame();
    expect(ref.pause).toHaveBeenCalled();
    expect(seek).toHaveBeenCalledWith(4072.375);
    await jest.runAllTimersAsync();
    await expect(frame).resolves.toBe(4072.375);
    expect(ctl.wantsPlayback()).toBe(false);
  });

  it.each(['during momentum', 'just after release'])(
    'uses the last exact seek %s, including native frame rounding',
    async (when) => {
      const old = gate();
      const last = gate();
      const { ctl, values, seek, ref } = useTestEditor(old, last);
      ctl.beginDrag();
      ctl.onTarget(1200);
      values.timeMs.set(2140);
      if (when === 'during momentum') values.mode.set(Mode.scrub);
      else ctl.endScrub(2140);
      const frame = ctl.pauseAtFrame();
      expect(values.mode.get()).toBe(Mode.idle);
      expect(ref.setScrubbing).toHaveBeenLastCalledWith(false);
      ctl.onTarget(2240);
      if (when === 'during momentum') ctl.endScrub(2260); // Late momentum-end event.
      old.resolve(1200);
      await jest.advanceTimersByTimeAsync(32);
      expect(seek.mock.calls).toEqual([[1200], [2140]]);
      last.resolve(2110);
      await jest.runAllTimersAsync();
      await expect(frame).resolves.toBe(2110);
      expect(values.timeMs.get()).toBe(2140);
    },
  );

  it.each(['seek', 'play', 'detach', 'failure', 'timeout', 'miss'])(
    'does not accept the wrong frame after %s',
    async (reason) => {
      const landing = gate();
      const { ctl, seek } = useTestEditor(landing);
      ctl.seekTo(5500);
      const frame = ctl.pauseAtFrame();
      if (reason === 'seek') ctl.seekTo(5520);
      if (reason === 'play') ctl.play();
      if (reason === 'detach') ctl.detach();
      if (reason === 'failure') landing.reject(new Error('No frame'));
      else if (reason === 'miss') {
        seek.mockResolvedValue(3000);
        landing.resolve(3000);
      } else if (reason !== 'timeout') landing.resolve(5500);
      await jest.runAllTimersAsync();
      await expect(frame).resolves.toBeNull();
    },
  );
});

describe('playhead drag and native seek', () => {
  function useTestDrag(targets: number[]) {
    const native = preview();
    const { ctl, values } = usePreviewTransport();
    ctl.setTotal(3000);
    ctl.onReady(native.ref);
    usePlayheadScroll(
      ctl.beginDrag,
      (x) => {
        if (ctl.dragging) values.timeMs.set(snapPlayhead(x / 0.1, 0.1, targets));
      },
      () => ctl.endScrub(values.timeMs.get()),
    );
    const handlers = mockScrollHandlers.mock.lastCall![0];
    const context = {};
    handlers.onBeginDrag({ contentOffset: { x: 0 } }, context);
    return { native, values, handlers, context };
  }

  it.each([
    { targets: [1000.5], expected: 1000.5 },
    { targets: [], expected: 1040 },
  ])(
    'seeks exactly to $expected on direct release, including a newer offset than the last scroll',
    async ({ targets, expected }) => {
      const { native, values, handlers, context } = useTestDrag(targets);
      handlers.onScroll({ contentOffset: { x: 88 } }, context);
      expect(values.timeMs.get()).toBe(880);
      handlers.onEndDrag({ contentOffset: { x: 104 }, targetContentOffset: { x: 104 } }, context);
      expect(native.seek.mock.calls).toEqual([[expected]]);
      await drain();
      expect(values.timeMs.get()).toBe(expected);
    },
  );

  it.each([{ velocity: { x: 1 } }, { velocity: { x: 0.5 }, targetContentOffset: { x: 201 } }])(
    'lets a fling travel through an edge, then seeks to its final snapped offset once',
    async (release) => {
      const { native, values, handlers, context } = useTestDrag([1000, 2000]);
      handlers.onEndDrag({ contentOffset: { x: 104 }, ...release }, context);
      expect(values.timeMs.get()).toBe(1000);
      expect(native.seek).not.toHaveBeenCalled();
      handlers.onScroll({ contentOffset: { x: 180 } }, context);
      expect(values.timeMs.get()).toBe(1800);
      const end = { contentOffset: { x: 202 } };
      handlers.onMomentumEnd(end, context);
      handlers.onMomentumEnd(end, context);
      expect(native.seek.mock.calls).toEqual([[2000]]);
      await drain();
      expect(values.timeMs.get()).toBe(2000);
    },
  );
});

it.each([true, false])(
  'advances narration to the beat cut and holds there with native playback %s',
  (playing) => {
    jest.useFakeTimers();
    try {
      const { ctl, values } = usePreviewTransport();
      ctl.setTotal(9000);
      ctl.beginBeatRecording(3100, 6000);
      expect(values.recordingEnd.get()).toBe(6000);
      if (playing) ctl.onTime(3100, true);
      jest.advanceTimersByTime(1000);
      mockFrame();
      expect(values.timeMs.get()).toBe(4100);
      // The still, or the last decoded video frame, can report paused time throughout.
      ctl.onTime(playing ? 5966 : 3100, false);
      jest.advanceTimersByTime(2500);
      mockFrame();
      expect(values.timeMs.get()).toBe(6000);
      jest.advanceTimersByTime(2000);
      mockFrame();
      expect(values.timeMs.get()).toBe(6000);
      ctl.endBeatRecording();
      expect(values.recordingEnd.get()).toBeNull();
      ctl.onTime(6500, true);
      jest.advanceTimersByTime(1000);
      mockFrame();
      // Back in ordinary Android playback, the capture clock no longer drives the ruler.
      expect(values.timeMs.get()).toBe(6500);
    } finally {
      jest.useRealTimers();
    }
  },
);

describe('preview initial placement', () => {
  it('cannot replay the opening position over an append queued during its first seek', async () => {
    const opening = gate();
    const append = gate();
    const native = preview(opening, append);
    const { ctl, values } = usePreviewTransport();
    ctl.setTotal(10000);
    ctl.place(9999);
    ctl.onReady(native.ref);
    ctl.onStatus(ready(10000));
    expect(native.seek.mock.calls).toEqual([[9999]]);

    ctl.setTotal(12000);
    ctl.seekTo(11999);
    expect(values.covered.get()).toBe(0);
    // iOS announces ready again for the rebuilt timeline while the opening seek is pending.
    ctl.onStatus(ready(12000));
    ctl.onStatus(ready(12000));
    expect(native.seek.mock.calls).toEqual([[9999]]);

    opening.resolve(9999);
    await drain();
    expect(native.seek.mock.calls).toEqual([[9999], [11999]]);
    expect(values.timeMs.get()).toBe(11999);
    append.resolve(11999);
    await drain();
    ctl.onTime(11960, false); // Frame rounding retains the exact insertion target.
    await expect(ctl.pauseAtFrame()).resolves.toBe(11960);
    jest.advanceTimersByTime(1500);
    expect(values.timeMs.get()).toBe(11999);
    expect(native.seek).toHaveBeenCalledTimes(2);
  });

  it('uncovers once the initial seek lands and sends it only once across duplicate ready events', async () => {
    const opening = gate();
    const native = preview(opening);
    const { ctl, values } = usePreviewTransport();
    ctl.setTotal(10000);
    ctl.place(3000);
    ctl.onReady(native.ref);
    ctl.onStatus(ready(10000));
    ctl.onStatus(ready(10000));
    ctl.onTime(0, false);
    expect(values.covered.get()).toBe(1);
    expect(values.timeMs.get()).toBe(3000);
    expect(native.seek.mock.calls).toEqual([[3000]]);
    opening.resolve(3000);
    await drain();
    expect(values.covered.get()).toBe(0);
    expect(values.timeMs.get()).toBe(3000);
  });

  it('a newer seek cancels an opening placement that has not been dispatched', async () => {
    const append = gate();
    const native = preview(append);
    const { ctl, values } = usePreviewTransport();
    ctl.setTotal(10000);
    ctl.place(9999);
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.seekTo(11999);
    ctl.onStatus(ready(12000));
    expect(values.covered.get()).toBe(0);
    expect(native.seek.mock.calls).toEqual([[11999]]);
    append.resolve(11999);
    await drain();
    expect(values.timeMs.get()).toBe(11999);
  });

  it('old completions and timeouts cannot uncover or settle a newer placement', async () => {
    const old = gate();
    const current = gate();
    const native = preview(old, current);
    const { ctl, values } = usePreviewTransport();
    ctl.setTotal(10000);
    ctl.place(3000);
    ctl.onReady(native.ref);
    ctl.onStatus(ready(10000));
    ctl.place(8000);
    old.resolve(3000);
    await drain();
    jest.advanceTimersByTime(1500);
    expect(values.covered.get()).toBe(1);
    expect(values.timeMs.get()).toBe(8000);
    ctl.onStatus(ready(10000));
    current.resolve(8000);
    await drain();
    expect(values.covered.get()).toBe(0);
    expect(values.timeMs.get()).toBe(8000);
  });

  it('unblocks the preview when an initial seek fails or times out', async () => {
    const failure = gate();
    const native = preview(failure);
    const { ctl, values } = usePreviewTransport();
    ctl.place(3000);
    ctl.onReady(native.ref);
    ctl.onStatus(ready(10000));
    failure.reject(new Error('preview released'));
    await drain();
    expect(values.covered.get()).toBe(0);

    const unanswered = gate();
    ctl.place(4000);
    ctl.onReady(preview(unanswered).ref);
    ctl.onStatus(ready(10000));
    jest.advanceTimersByTime(1500);
    expect(values.covered.get()).toBe(0);
    unanswered.resolve(4000);
    await drain();
  });

  it('a detached preview cannot finish placement over its replacement', async () => {
    const old = gate();
    const current = gate();
    const { ctl, values } = usePreviewTransport();
    ctl.place(3000);
    ctl.onReady(preview(old).ref);
    ctl.onStatus(ready(10000));
    ctl.detach();
    expect(values.covered.get()).toBe(0);
    ctl.place(6000);
    ctl.onReady(preview(current).ref);
    ctl.onStatus(ready(10000));
    old.resolve(3000);
    await drain();
    expect(values.covered.get()).toBe(1);
    expect(values.timeMs.get()).toBe(6000);
    current.resolve(6000);
    await drain();
    expect(values.covered.get()).toBe(0);
    expect(values.timeMs.get()).toBe(6000);
  });
});

describe('preview seek reconciliation', () => {
  it('distinguishes a newer transport or edit command from native readiness while awaiting Play', () => {
    const { ctl } = usePreviewTransport();
    const initial = ctl.getTransportIntent();
    ctl.onReady(preview().ref);
    ctl.setTotal(12000);
    ctl.onStatus(ready(12000));
    ctl.onTime(3000, false);
    expect(ctl.getTransportIntent()).toBe(initial);
    for (const act of [
      ctl.play,
      ctl.pause,
      () => ctl.seekTo(4000),
      ctl.beginDrag,
      ctl.cancelPendingPreview,
    ]) {
      const before = ctl.getTransportIntent();
      act();
      expect(ctl.getTransportIntent()).not.toBe(before);
    }
  });

  it('waits for the recorder preview to reach zero through immediate and delayed swap retries', async () => {
    mockPlatform.OS = 'ios';
    const old = [gate(), gate(), gate()];
    const corrected = gate();
    const native = preview(...old, corrected);
    const { ctl } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.onTime(4500, false);
    ctl.seekTo(0, { playOnLanding: true });
    for (const answer of old) {
      answer.resolve(4500);
      await drain();
    }
    expect(native.ref.play).not.toHaveBeenCalled();
    jest.advanceTimersByTime(100);
    expect(native.seek.mock.calls).toEqual([[0], [0], [0], [0]]);
    expect(native.ref.play).not.toHaveBeenCalled();
    corrected.resolve(0);
    await drain();
    jest.advanceTimersByTime(5000);
    expect(ctl.getPlayheadMs()).toBe(0);
    expect(native.ref.play).toHaveBeenCalledTimes(1);
  });

  it.each(['blur', 'seek', 'edit', 'pause', 'timeout'] as const)(
    'does not start a superseded recorder preview after %s',
    async (next) => {
      mockMountEffects = true;
      const landing = gate();
      const { ref } = preview(landing);
      const { ctl } = usePreviewTransport();
      ctl.onReady(ref);
      ctl.setTotal(12000);
      ctl.seekTo(0, { playOnLanding: true });
      if (next === 'blur') mockCleanup!();
      if (next === 'seek') ctl.seekTo(3000);
      if (next === 'edit') ctl.cancelPendingPreview();
      if (next === 'pause') ctl.toggle();
      if (next === 'timeout') jest.advanceTimersByTime(2000);
      landing.resolve(0);
      await drain();
      jest.advanceTimersByTime(5000);
      expect(ref.play).not.toHaveBeenCalled();
      expect(ctl.wantsPlayback()).toBe(false);
      if (next === 'seek') expect(ctl.getPlayheadMs()).toBe(3000);
    },
  );

  it('stays paused if every recorder preview seek lands on the old frame', async () => {
    const native = preview();
    native.seek.mockResolvedValue(4500);
    const { ctl } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.seekTo(0, { playOnLanding: true });
    await jest.runAllTimersAsync();
    expect(native.seek).toHaveBeenCalledTimes(3);
    expect(native.ref.play).not.toHaveBeenCalled();
    expect(ctl.wantsPlayback()).toBe(false);
  });

  it('holds the next take behind a saved audio rebuild and its return-position seek', async () => {
    const returned = gate();
    const native = preview(returned);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(75000);
    ctl.onTime(5300, false);
    ctl.endTrim(4352.69);
    let settled = false;
    const barrier = ctl.waitUntilSettled().then((ready) => {
      settled = ready;
    });
    jest.advanceTimersByTime(32);
    await drain();
    expect(settled).toBe(false);
    expect(native.seek).not.toHaveBeenCalled();
    ctl.onStatus(ready(75000));
    ctl.onTime(5300, false); // old swap position cannot displace the return target
    expect(values.timeMs.get()).toBe(4352.69);
    expect(native.seek).toHaveBeenCalledWith(4352.69);
    expect(settled).toBe(false);
    returned.resolve(4352.69);
    await drain();
    jest.advanceTimersByTime(32);
    await barrier;
    expect(settled).toBe(true);
    expect(ctl.lastMs).toBe(4352.69);
  });

  it('retries the current append target when a rebuild lands at the old position', async () => {
    const swap = gate();
    const corrected = gate();
    const native = preview(swap, corrected);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.seekTo(11999);

    swap.resolve(9999); // The native swap's automatic seek won after its ready event.
    await drain();
    expect(native.seek.mock.calls).toEqual([[11999], [11999]]);
    expect(values.timeMs.get()).toBe(11999);
    ctl.onTime(9999, false);
    expect(values.timeMs.get()).toBe(11999);

    corrected.resolve(11999);
    await drain();
    expect(values.timeMs.get()).toBe(11999);
    expect(native.seek).toHaveBeenCalledTimes(2);
  });

  it('gives a newer intent priority over an in-flight retry', async () => {
    const swap = gate();
    const retry = gate();
    const newest = gate();
    const native = preview(swap, retry, newest);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.seekTo(11999);
    swap.resolve(9999);
    await drain();

    ctl.seekTo(3000);
    retry.resolve(9999);
    await drain();
    expect(native.seek.mock.calls).toEqual([[11999], [11999], [3000]]);
    expect(values.timeMs.get()).toBe(3000);
    newest.resolve(3000);
    await drain();
    expect(values.timeMs.get()).toBe(3000);
    expect(native.seek).toHaveBeenCalledTimes(3);
  });

  it('bounds retries and accepts the actual frame when the target remains unreachable', async () => {
    const attempts = [gate(), gate(), gate()];
    const native = preview(...attempts);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.seekTo(11999);
    for (const [index, attempt] of attempts.entries()) {
      attempt.resolve(9999);
      await drain();
      expect(values.timeMs.get()).toBe(index < 2 ? 11999 : 9999);
    }
    expect(native.seek.mock.calls).toEqual([[11999], [11999], [11999]]);
    jest.advanceTimersByTime(5000);
    await drain();
    expect(native.seek).toHaveBeenCalledTimes(3);
  });

  it('on iOS, seeks again from a rebuild landing a frame off, later while it answers at once', async () => {
    // An end trim on an iPhone at 1.1x: the swap kept the grip's frame (7303.333), and the new
    // timeline answered seeks to the clip's last frame (7300) at once from there.
    mockPlatform.OS = 'ios';
    const early = [gate(), gate(), gate()];
    const native = preview(...early);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(7333);
    ctl.seekTo(7300);
    for (const answer of early) {
      answer.resolve(7303.333);
      await drain();
    }
    expect(native.seek.mock.calls).toEqual([[7300], [7300], [7300]]);
    expect(values.timeMs.get()).toBe(7300);
    jest.advanceTimersByTime(100);
    await drain();
    expect(native.seek).toHaveBeenCalledTimes(4);
    expect(values.timeMs.get()).toBe(7300);
    jest.advanceTimersByTime(5000);
    await drain();
    expect(native.seek).toHaveBeenCalledTimes(4);
  });

  /** On iOS, the rebuild answers the seek to 7300 at once from the grip's frame three times:
   * a later retry is then scheduled. */
  async function missThrice({ ctl }: ReturnType<typeof usePreviewTransport>) {
    mockPlatform.OS = 'ios';
    const early = [gate(), gate(), gate()];
    const native = preview(...early);
    ctl.onReady(native.ref);
    ctl.setTotal(7333);
    ctl.seekTo(7300);
    for (const answer of early) {
      answer.resolve(7303.333);
      await drain();
    }
    expect(native.seek).toHaveBeenCalledTimes(3);
    return native;
  }

  it('on iOS, counts a scheduled retry as a seek on its way', async () => {
    const transport = usePreviewTransport();
    const { ctl } = transport;
    await missThrice(transport);
    // What the voiceover's start guard reads.
    expect(ctl.seeking()).toBe(true);
    let settled = false;
    void ctl.waitUntilSettled().then(() => {
      settled = true;
    });
    jest.advanceTimersByTime(50);
    await drain();
    expect(settled).toBe(false);
    jest.advanceTimersByTime(50);
    await drain();
    jest.advanceTimersByTime(16);
    await drain();
    expect(settled).toBe(true);
    expect(ctl.seeking()).toBe(false);
  });

  it("on iOS, a stray paused report doesn't cancel a scheduled retry", async () => {
    const transport = usePreviewTransport();
    const { ctl, values } = transport;
    const native = await missThrice(transport);
    ctl.onTime(7200, false);
    expect(values.timeMs.get()).toBe(7300);
    jest.advanceTimersByTime(100);
    await drain();
    expect(native.seek).toHaveBeenCalledTimes(4);
    expect(values.timeMs.get()).toBe(7300);
  });

  it.each(['seek', 'play', 'drag'] as const)(
    'on iOS, a newer %s replaces a scheduled retry',
    async (next) => {
      const transport = usePreviewTransport();
      const { ctl } = transport;
      const native = await missThrice(transport);
      if (next === 'seek') ctl.seekTo(3000);
      if (next === 'play') ctl.play();
      if (next === 'drag') ctl.beginDrag();
      await drain();
      expect(ctl.seeking()).toBe(false);
      jest.advanceTimersByTime(1000);
      await drain();
      expect(native.seek.mock.calls.filter(([ms]) => ms === 7300)).toHaveLength(3);
    },
  );

  it('on iOS, seeks to the end without retrying its 1 ms short landing', async () => {
    mockPlatform.OS = 'ios';
    const native = preview();
    native.seek.mockResolvedValue(9999);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(10000);
    ctl.seekTo(10000, { allowEnd: true });
    await drain();
    expect(native.seek).toHaveBeenCalledTimes(1);
    expect(values.timeMs.get()).toBe(10000);
  });

  it('accepts normal frame rounding without another seek', async () => {
    const native = preview();
    native.seek.mockResolvedValue(11960);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(native.ref);
    ctl.setTotal(12000);
    ctl.seekTo(11999);
    await drain();
    expect(values.timeMs.get()).toBe(11999);
    expect(native.seek).toHaveBeenCalledTimes(1);
  });
});

it('can keep a narration selection at the exact timeline end', async () => {
  const { ctl, values } = usePreviewTransport();
  const native = preview();
  ctl.setTotal(10000);
  ctl.onReady(native.ref);
  ctl.seekTo(12000, { allowEnd: true });
  await drain();
  expect(ctl.lastMs).toBe(10000);
  expect(values.timeMs.get()).toBe(10000);
  expect(native.seek).toHaveBeenCalledWith(10000);
});

describe('previewBuildFailed', () => {
  const status = (s: Partial<PreviewStatus>): PreviewStatus => ({
    durationMs: 0,
    clipStartsMs: [],
    ready: false,
    ...s,
  });

  it('blocks Play while the timeline failed to build (#365)', () => {
    expect(previewBuildFailed(status({ error: 'The trim starts at 11990 ms, past the end' }))).toBe(
      true,
    );
  });

  it('keeps Play for a ready preview, an interrupted voiceover, or no status yet', () => {
    expect(previewBuildFailed(null)).toBe(false);
    expect(previewBuildFailed(status({ ready: false }))).toBe(false);
    expect(previewBuildFailed(status({ ready: true, durationMs: 5000 }))).toBe(false);
    expect(
      previewBuildFailed(
        status({ ready: true, durationMs: 5000, error: 'Voiceover was cancelled' }),
      ),
    ).toBe(false);
  });
});

describe('full-screen playback', () => {
  function useTestPlayback(playing: boolean, ...landings: ReturnType<typeof gate>[]) {
    const { ref, seek } = preview(...landings);
    const { ctl, values } = usePreviewTransport();
    ctl.onReady(ref);
    ctl.setTotal(10000);
    ctl.onTime(2000, playing);
    mockFrame();
    return { ctl, values, ref, seek };
  }

  it('queues the latest side tap, then keeps playing if another tap beats the resumed frame', async () => {
    const first = gate();
    const second = gate();
    const third = gate();
    const { ctl, ref, seek } = useTestPlayback(true, first, second, third);
    ctl.selectRate(1.5);
    const forward = () => ctl.jumpPreviewTo(ctl.getPlayheadMs() + 2000);
    expect(forward()).toBe(true);
    ctl.onTime(2050, true);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(4000);
    expect(forward()).toBe(true);
    expect(seek.mock.calls).toEqual([[4000]]);
    first.resolve(4000);
    await drain();
    expect(seek.mock.calls).toEqual([[4000], [6000]]);
    expect(ref.play).not.toHaveBeenCalled();
    second.resolve(6000);
    await drain();
    expect(ref.play).toHaveBeenCalledTimes(1);
    ctl.onTime(4050, true);
    ctl.onTime(4000, false);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(6000);
    expect(forward()).toBe(true);
    third.resolve(8000);
    await drain();
    expect(ref.play).toHaveBeenCalledTimes(2);
    ctl.onTime(6000, false);
    ctl.onTime(6000, true);
    ctl.onTime(7990, true); // A resumed decoder can report the preceding display frame.
    jest.advanceTimersByTime(100);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(8000);
    ctl.onTime(8150, true);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(8150);
    expect(ref.setPlaybackRate).toHaveBeenCalledTimes(1);
    expect(ref.setPlaybackRate).toHaveBeenCalledWith(1.5);
  });

  it('keeps paused jumps exact across late frames and clamps at both ends', async () => {
    const { ctl, ref, seek } = useTestPlayback(false);
    expect(ctl.jumpPreviewTo(-300)).toBe(true);
    await drain();
    ctl.onTime(2000, false);
    ctl.onTime(2040, true);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(0);
    expect(ctl.playing).toBe(false);
    expect(ctl.jumpPreviewTo(11000)).toBe(true);
    await drain();
    ctl.onTime(9990, false);
    expect(ctl.getPlayheadMs()).toBe(10000);
    expect(seek.mock.calls).toEqual([[0], [10000]]);
    expect(ref.play).not.toHaveBeenCalled();
  });

  it('pauses at the end, including when a previous jump was scheduled to resume', async () => {
    const first = gate();
    const { ctl, ref } = useTestPlayback(true, first);
    ctl.jumpPreviewTo(6000);
    ctl.jumpPreviewTo(18000);
    first.resolve(6000);
    await drain();
    await drain();
    ctl.onTime(6100, true);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(10000);
    expect(ctl.playing).toBe(false);
    expect(ref.play).not.toHaveBeenCalled();
  });

  it('keeps a pause requested between native play and its first frame', async () => {
    const { ctl, ref } = useTestPlayback(false);
    ctl.play();
    ctl.jumpPreviewTo(4500);
    await drain();
    expect(ref.play).toHaveBeenCalledTimes(2);
    ctl.toggle();
    ctl.onTime(4500, true);
    ctl.jumpPreviewTo(8200);
    await drain();
    expect(ref.play).toHaveBeenCalledTimes(2);
    expect(ctl.getPlayheadMs()).toBe(8200);
  });

  it('accepts normal time and rate changes after the first resumed frame', async () => {
    const { ctl, ref } = useTestPlayback(true);
    ctl.selectRate(3);
    ctl.jumpPreviewTo(5000);
    await drain();
    ctl.onTime(5000, true);
    jest.advanceTimersByTime(80);
    mockFrame();
    ctl.selectRate(0.5);
    jest.advanceTimersByTime(40);
    ctl.onTime(5279, true);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(5279);
    ctl.startHold();
    ctl.endHold();
    expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(0.5);
    expect(ctl.playing).toBe(true);
    ctl.pause();
    expect(ctl.playing).toBe(false);
  });

  it('waits for an iOS retry if a slow scrub lands on the wrong frame just before timeout', async () => {
    mockPlatform.OS = 'ios';
    const early = [gate(), gate(), gate()];
    const { ctl, ref, seek } = useTestPlayback(true, ...early);
    ctl.beginPreviewScrub();
    ctl.endPreviewScrub(6500);
    jest.advanceTimersByTime(1450);
    for (const answer of early) {
      answer.resolve(2000);
      await drain();
    }
    jest.advanceTimersByTime(50);
    expect(ref.play).not.toHaveBeenCalled();
    jest.advanceTimersByTime(50);
    await drain();
    expect(seek).toHaveBeenCalledTimes(4);
    expect(ctl.getPlayheadMs()).toBe(6500);
    expect(ref.play).toHaveBeenCalledTimes(1);
  });

  it('still sends the last jump if an older seek goes unanswered', async () => {
    const stuck = gate();
    const final = gate();
    const { ctl, ref, seek } = useTestPlayback(true, stuck, final);
    ctl.jumpPreviewTo(5000);
    ctl.jumpPreviewTo(8000);
    jest.advanceTimersByTime(1500);
    expect(seek.mock.calls).toEqual([[5000], [8000]]);
    expect(ref.play).not.toHaveBeenCalled();
    final.resolve(8000);
    await drain();
    stuck.resolve(5000);
    await drain();
    expect(ctl.getPlayheadMs()).toBe(8000);
    expect(ref.play).toHaveBeenCalledTimes(1);
  });

  it('leaves an unusable, busy, or recording transport alone', () => {
    const { ctl, ref, seek } = useTestPlayback(false);
    expect(ctl.jumpPreviewTo(NaN)).toBe(false);
    ctl.beginDrag();
    expect(ctl.jumpPreviewTo(5000)).toBe(false);
    ctl.endTrim(4000);
    expect(ctl.jumpPreviewTo(5000)).toBe(false);
    ctl.afterBuild = null;
    ctl.beginBeatRecording(1000, 5000);
    expect(ctl.jumpPreviewTo(5000)).toBe(false);
    ctl.endBeatRecording();
    ctl.onStatus({ ...ready(10000), ready: false, error: 'Build failed' });
    expect(ctl.jumpPreviewTo(5000)).toBe(false);
    ctl.detach();
    expect(ctl.jumpPreviewTo(5000)).toBe(false);
    ctl.onReady(ref);
    ctl.setTotal(0);
    expect(ctl.jumpPreviewTo(5000)).toBe(false);
    expect(seek).not.toHaveBeenCalled();
  });

  it('on iOS, runs the playhead at double speed only for the hold without restarting playback', () => {
    mockPlatform.OS = 'ios';
    const { ctl, ref } = useTestPlayback(true);
    jest.advanceTimersByTime(25);
    mockFrame();
    ctl.startHold();
    jest.advanceTimersByTime(100);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(2225);
    ctl.endHold();
    jest.advanceTimersByTime(100);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(2325);
    expect(ref.setPlaybackRate).toHaveBeenNthCalledWith(1, 2);
    expect(ref.setPlaybackRate).toHaveBeenNthCalledWith(2, 1);
    expect(ref.play).not.toHaveBeenCalled();
    expect(ref.pause).not.toHaveBeenCalled();
    expect(ref.seek).not.toHaveBeenCalled();
  });

  it('release restores a paused start, even when ending a hold twice on exit', () => {
    const { ctl, ref } = useTestPlayback(false);
    ctl.startHold();
    expect(ref.play).toHaveBeenCalledTimes(1);
    ctl.onTime(2450, true);
    ctl.endHold();
    ctl.endHold();
    expect(ref.pause).toHaveBeenCalledTimes(1);
    expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(1);
    expect(ctl.playing).toBe(false);
  });

  it('does not start after a short hold ends while a seek is outstanding', async () => {
    const landing = gate();
    const { ctl, ref } = useTestPlayback(false, landing);
    ctl.seekTo(4500);
    ctl.startHold();
    ctl.endHold();
    landing.resolve(4500);
    await drain();
    expect(ref.play).not.toHaveBeenCalled();
    expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(1);
  });

  it.each([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 1.37])(
    'on iOS, keeps a %s× choice through a hold, scrub, pause, and a new player',
    async (rate) => {
      mockPlatform.OS = 'ios';
      const { ctl, ref } = useTestPlayback(true);
      ctl.selectRate(rate);
      jest.advanceTimersByTime(100);
      mockFrame();
      expect(ctl.getPlayheadMs()).toBeCloseTo(2000 + 100 * rate);
      ctl.startHold();
      jest.advanceTimersByTime(100);
      mockFrame();
      expect(ctl.getPlayheadMs()).toBeCloseTo(2200 + 100 * rate);
      ctl.endHold();
      jest.advanceTimersByTime(100);
      mockFrame();
      expect(ctl.getPlayheadMs()).toBeCloseTo(2200 + 200 * rate);
      expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(rate);
      ctl.beginPreviewScrub();
      ctl.endPreviewScrub(6500);
      await drain();
      ctl.pause();
      expect(ctl.defaultRate).toBe(rate);
      ctl.detach();
      const next = preview().ref;
      ctl.onReady(next);
      if (rate === 1) expect(next.setPlaybackRate).not.toHaveBeenCalled();
      else expect(next.setPlaybackRate).toHaveBeenCalledWith(rate);
      expect(next.play).not.toHaveBeenCalled();
    },
  );

  it('applies the preference before the first play and keeps a paused selection paused', () => {
    const { ctl } = usePreviewTransport(false, true, 1.75);
    const { ref } = preview();
    ctl.onReady(ref);
    expect(ref.setPlaybackRate).toHaveBeenCalledWith(1.75);
    ctl.selectRate(0.75);
    expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(0.75);
    expect(ref.play).not.toHaveBeenCalled();
    expect(ref.seek).not.toHaveBeenCalled();
  });

  it('a native stop ends a hold and restores the chosen speed', () => {
    const { ctl, ref } = useTestPlayback(true);
    ctl.selectRate(1.35);
    ctl.startHold();
    ctl.onTime(10000, false);
    expect(ref.setPlaybackRate).toHaveBeenLastCalledWith(1.35);
    expect(ctl.holdStart).toBeNull();
  });

  it('uses real time in Voiceover even with a saved playback speed', () => {
    const { ctl } = usePreviewTransport(true, true, 2.5);
    const { ref } = preview();
    ctl.onReady(ref);
    ctl.setTotal(10000);
    ctl.onTime(1000, true);
    jest.advanceTimersByTime(100);
    mockFrame();
    expect(ctl.getPlayheadMs()).toBe(1100);
    expect(ref.setPlaybackRate).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'seeks exactly before restoring playback (playing=%s)',
    async (playing) => {
      const moving = gate();
      const final = gate();
      const { ctl, ref, seek } = useTestPlayback(playing, moving, final);
      ctl.beginPreviewScrub();
      expect(ctl.dragging).toBe(true);
      expect(ref.setScrubbing).toHaveBeenCalledWith(true);
      ctl.onTarget(3900);
      ctl.endPreviewScrub(4200);
      ctl.onTarget(4100); // late UI frame from before release
      expect(ctl.dragging).toBe(false);
      expect(ref.setScrubbing).toHaveBeenLastCalledWith(false);
      moving.resolve(3900);
      await drain();
      expect(seek.mock.calls).toEqual([[3900], [4200]]);
      expect(ref.play).not.toHaveBeenCalled();
      final.resolve(4200);
      await drain();
      expect(ctl.getPlayheadMs()).toBe(4200);
      expect(ref.play).toHaveBeenCalledTimes(playing ? 1 : 0);
    },
  );

  it('a pause during a drag cancels automatic resume', async () => {
    const { ctl, ref } = useTestPlayback(true);
    ctl.beginPreviewScrub();
    ctl.pause();
    ctl.endPreviewScrub(3000);
    await drain();
    expect(ref.play).not.toHaveBeenCalled();
  });
});
