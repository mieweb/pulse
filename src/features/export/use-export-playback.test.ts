import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { VideoPlayer, VideoView } from 'expo-video';

// Drive the actual export and parked-playback hooks through renders and native events. The
// small harness keeps effect dependencies/cleanup; no video decoder or native renderer is used.
type Slot = { deps?: readonly unknown[]; cleanup?: () => void; phase: 'layout' | 'passive' };
let mockSlots: Slot[] = [];
let mockIndex = 0;
let mockEffects: (() => void)[] = [];
function mockEffect(
  phase: Slot['phase'],
  effect: () => void | (() => void),
  deps?: readonly unknown[],
) {
  const index = mockIndex++;
  const slot = mockSlots[index];
  if (
    slot &&
    deps &&
    deps.length === slot.deps?.length &&
    deps.every((value, i) => Object.is(value, slot.deps?.[i]))
  )
    return;
  mockEffects.push(() => {
    slot?.cleanup?.();
    mockSlots[index] = { deps, cleanup: effect() || undefined, phase };
  });
}
function mockUseEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  mockEffect('passive', effect, deps);
}
function mockUseLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  mockEffect('layout', effect, deps);
}
const mockRefs: { current: unknown }[] = [];
jest.mock('react', () => ({
  useEffect: mockUseEffect,
  useLayoutEffect: mockUseLayoutEffect,
  useRef: (current: unknown) => (mockRefs[mockIndex++] ??= { current }),
}));

type NativeEvent = { isPlaying?: boolean; playbackRate?: number; oldPlaybackRate?: number };
type Listener = (event: NativeEvent) => void;
type FakePlayer = ReturnType<typeof makePlayer>;
jest.mock('expo', () => ({
  useEvent: (player: FakePlayer) => ({ isPlaying: player.playing }),
  useEventListener: (player: FakePlayer, event: string, listener: Listener) =>
    mockUseEffect(() => player.addListener(event, listener).remove, [player, event, listener]),
}));
let mockFocused = true;
jest.mock('@/core/navigation/focus', () => ({ useScreenFocused: () => mockFocused }));
const mockAppListeners = new Set<(state: string) => void>();
const mockAppState = {
  currentState: 'active',
  addEventListener: (_event: string, listener: (state: string) => void) => {
    mockAppListeners.add(listener);
    return { remove: () => mockAppListeners.delete(listener) };
  },
};
const mockPlatform = { OS: 'ios' };
jest.mock('react-native', () => ({
  get Platform() {
    return mockPlatform;
  },
  get AppState() {
    return mockAppState;
  },
}));

/* eslint-disable import/first -- Native stand-ins above exercise both real hooks. */
import { useExportPlayback } from './use-export-playback';
/* eslint-enable import/first */

function makePlayer() {
  const listeners = new Map<string, Set<Listener>>();
  let rate = 1;
  const player = {
    playing: false,
    currentTime: 0,
    get playbackRate() {
      return rate;
    },
    set playbackRate(value: number) {
      const previous = rate;
      rate = Math.fround(value); // Expo's native rate is a Float.
      if (rate !== previous)
        player.emit('playbackRateChange', { playbackRate: rate, oldPlaybackRate: previous });
      if (mockPlatform.OS === 'ios' && !player.playing) {
        // Expo sets AVPlayer.rate directly, without calling the JS play method.
        player.playing = true;
        player.emit('playingChange', { isPlaying: true });
      }
    },
    released: false,
    play: jest.fn(() => {
      player.playing = true;
      player.emit('playingChange', { isPlaying: true });
    }),
    pause: jest.fn(() => {
      if (player.released) throw new Error('Native player has already been released');
      player.playing = false;
      player.emit('playingChange', { isPlaying: false });
    }),
    emit: (event: string, data: NativeEvent = {}) => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(data);
    },
    addListener: (event: string, listener: Listener) => {
      const group = listeners.get(event) ?? new Set<Listener>();
      listeners.set(event, group);
      group.add(listener);
      return { remove: () => group.delete(listener) };
    },
    listenerCount: () => [...listeners.values()].reduce((sum, group) => sum + group.size, 0),
  };
  return player;
}
function render(
  player: FakePlayer,
  blocked = false,
  rate = 1,
  chooseRate = jest.fn<(rate: number) => void>(),
  automaticPictureInPicture = false,
  canControl?: () => boolean,
) {
  mockIndex = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Controlled hook harness.
  const result = useExportPlayback(
    player as unknown as VideoPlayer,
    blocked,
    rate,
    chooseRate,
    automaticPictureInPicture,
    canControl,
  );
  for (const effect of mockEffects.splice(0)) effect();
  return result;
}
function appState(state: string) {
  mockAppState.currentState = state;
  for (const listener of [...mockAppListeners]) listener(state);
}
function unmount(releasePlayer?: () => void) {
  for (const slot of mockSlots.filter((slot) => slot.phase === 'layout')) slot.cleanup?.();
  // useVideoPlayer's earlier passive cleanup releases the handle before later passive effects.
  releasePlayer?.();
  for (const slot of mockSlots.filter((slot) => slot.phase === 'passive')) slot.cleanup?.();
  mockSlots = [];
}

beforeEach(() => {
  mockSlots = [];
  mockPlatform.OS = 'ios';
  mockRefs.length = 0;
  mockIndex = 0;
  mockEffects = [];
  mockFocused = true;
  mockAppState.currentState = 'active';
  mockAppListeners.clear();
});
afterEach(() => unmount());

describe('export preview playback', () => {
  it('hands playback to PiP, lets its native controls pause and resume, and pauses on background close', () => {
    const player = makePlayer();
    const playback = render(player, false, 1.5, undefined, true);
    expect(playback.pictureInPicture.startsPictureInPictureAutomatically).toBe(false);
    playback.togglePlay();
    const pip = render(player, false, 1.5, undefined, true).pictureInPicture;
    expect(pip.startsPictureInPictureAutomatically).toBe(true);
    expect(pip.allowsPictureInPicture).toBe(true);
    appState('inactive');
    expect(player.playing).toBe(true); // The handoff starts before background.
    pip.onPictureInPictureStart();
    appState('background');
    expect(player.playing).toBe(true);
    player.pause();
    playback.togglePlay(); // Only native PiP controls can restart it here.
    expect(player.playing).toBe(false);
    player.play();
    expect(player.playing).toBe(true);
    expect(player.playbackRate).toBe(1.5);

    pip.onPictureInPictureStop();
    expect(player.playing).toBe(false);
    player.play(); // No audio-only background playback after PiP closes.
    expect(player.playing).toBe(false);
    appState('active');
    expect(player.playing).toBe(false);
  });

  it('leaves a paused preview alone and rejects background play when PiP never starts', () => {
    const player = makePlayer();
    render(player, false, 1, undefined, true);
    appState('inactive');
    appState('background');
    expect(player.play).not.toHaveBeenCalled();
    player.play(); // Native controls cannot start background audio without a PiP window.
    expect(player.playing).toBe(false);
  });

  it.each(['blur', 'sheet'])(
    'pauses even active PiP on %s, then waits for manual Play',
    (reason) => {
      const player = makePlayer();
      const active = render(player, false, 1, undefined, true);
      active.togglePlay();
      active.pictureInPicture.onPictureInPictureStart();
      appState('background');
      mockFocused = reason !== 'blur';
      const blocked = render(player, reason === 'sheet', 1, undefined, true);
      expect(blocked.pictureInPicture.allowsPictureInPicture).toBe(false);
      expect(blocked.pictureInPicture.startsPictureInPictureAutomatically).toBe(false);
      expect(player.playing).toBe(false);
      player.play();
      expect(player.playing).toBe(false);
      appState('active');
      mockFocused = true;
      render(player, false, 1, undefined, true);
      expect(player.playing).toBe(false);
    },
  );

  it.each([true, false])(
    'returns video to the Export view without changing play state (%s)',
    (playing) => {
      const player = makePlayer();
      const { pictureInPicture, togglePlay } = render(player, false, 1, undefined, true);
      const stopPictureInPicture = jest.fn(async () => {});
      pictureInPicture.ref.current = { stopPictureInPicture } as unknown as VideoView;
      togglePlay();
      appState('inactive');
      pictureInPicture.onPictureInPictureStart();
      appState('background');
      if (!playing) player.pause();
      expect(stopPictureInPicture).not.toHaveBeenCalled();
      appState('active');
      expect(stopPictureInPicture).toHaveBeenCalledTimes(1);
      pictureInPicture.onPictureInPictureStop();
      expect(player.playing).toBe(playing);
    },
  );

  it('keeps playing when PiP is restored to the foreground and releases its player on unmount', () => {
    const player = makePlayer();
    const playback = render(player, false, 1, undefined, true);
    playback.togglePlay();
    playback.pictureInPicture.onPictureInPictureStart();
    appState('background');
    appState('inactive');
    playback.pictureInPicture.onPictureInPictureStop();
    appState('active');
    expect(player.playing).toBe(true);
    playback.pictureInPicture.onPictureInPictureStart();
    appState('background');
    unmount(() => {
      player.released = true;
    });
    expect(player.playing).toBe(false);
    expect(() => playback.pictureInPicture.onPictureInPictureStop()).not.toThrow();
  });

  it('applies the shared speed on either Play, changes it live, and leaves a paused position alone', () => {
    const player = makePlayer();
    player.currentTime = 12;
    render(player, false, 2.36);
    const paused = render(player, false, 0.67);
    expect(player.playing).toBe(false);
    expect(player.playbackRate).toBe(1);

    paused.togglePlay();
    expect(player.playbackRate).toBeCloseTo(0.67);
    render(player, false, 2.36).togglePlay();
    expect(player.playbackRate).toBeCloseTo(2.36);
    expect(player.playing).toBe(false);
    render(player, false, 0.5);
    expect(player.playing).toBe(false);
    expect(player.currentTime).toBe(12);

    player.play(); // Native Play control.
    render(player, false, 0.5);
    expect(player.playbackRate).toBe(0.5);
  });

  it.each(['ios', 'android'])('starts once at the newly selected speed on %s', (os) => {
    mockPlatform.OS = os;
    const player = makePlayer();
    render(player).togglePlay();
    render(player).togglePlay();
    player.play.mockClear();
    render(player, false, 2.5).togglePlay();
    expect(player.play).toHaveBeenCalledTimes(os === 'ios' ? 0 : 1);
    expect(player.playing).toBe(true);
    expect(player.playbackRate).toBe(2.5);
    render(player, false, 2.5).togglePlay();
    render(player, false, 2.5).togglePlay();
    expect(player.play).toHaveBeenCalledTimes(os === 'ios' ? 1 : 2);
    expect(player.playing).toBe(true);
  });

  it('shares a native speed-menu choice without writing back initialization or app commands', () => {
    const player = makePlayer();
    const chooseRate = jest.fn<(rate: number) => void>();
    const playback = render(player, false, 1.37, chooseRate);
    player.emit('playbackRateChange', { playbackRate: 1 });
    player.emit('playbackRateChange', { playbackRate: 1, oldPlaybackRate: 1 });
    playback.togglePlay();
    expect(chooseRate).not.toHaveBeenCalled();
    player.playbackRate = 1.83;
    expect(chooseRate.mock.calls).toEqual([[1.83]]);
    render(player, false, 1.83, chooseRate);
    player.playbackRate = 0.25; // Some native menus also offer speeds outside Pulse's range.
    expect(player.playbackRate).toBeCloseTo(1.83);
    expect(chooseRate.mock.calls).toEqual([[1.83]]);
  });

  it('opens paused and only plays or pauses on a manual toggle', () => {
    const player = makePlayer();
    player.playing = true; // A reused/native handle cannot carry playback into the preview.
    render(player);
    expect(player.playing).toBe(false);
    expect(player.play).not.toHaveBeenCalled();
    expect(render(player).isPlaying).toBe(false);

    render(player).togglePlay();
    expect(player.playing).toBe(true);
    expect(render(player).isPlaying).toBe(true);
    render(player).togglePlay();
    expect(player.playing).toBe(false);
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it('stays paused when returning from another screen until Play is pressed', () => {
    const player = makePlayer();
    render(player).togglePlay();
    mockFocused = false;
    const blurred = render(player);
    expect(player.playing).toBe(false);
    blurred.togglePlay();
    player.play(); // Native controls must also respect an unfocused screen.
    expect(player.playing).toBe(false);

    mockFocused = true;
    const returned = render(player);
    expect(player.playing).toBe(false);
    expect(player.play).toHaveBeenCalledTimes(2);
    returned.togglePlay();
    expect(player.playing).toBe(true);
  });

  it.each(['inactive', 'background'])('stays paused after %s and foreground', (state) => {
    const player = makePlayer();
    const playback = render(player);
    playback.togglePlay();
    appState(state);
    expect(player.playing).toBe(false);
    playback.togglePlay();
    player.play(); // An external/native attempt cannot restart it in the background.
    expect(player.playing).toBe(false);

    appState('active');
    expect(player.playing).toBe(false);
    expect(player.play).toHaveBeenCalledTimes(2);
    playback.togglePlay();
    expect(player.playing).toBe(true);
  });

  it('pauses for a share/send sheet and waits for a manual play after it closes', () => {
    const player = makePlayer();
    render(player).togglePlay();
    const blocked = render(player, true);
    expect(player.playing).toBe(false);
    blocked.togglePlay();
    player.play();
    expect(player.playing).toBe(false);

    const returned = render(player, false);
    expect(player.playing).toBe(false);
    expect(player.play).toHaveBeenCalledTimes(2);
    returned.togglePlay();
    expect(player.playing).toBe(true);
  });

  it('starts a regenerated source paused and removes the previous lifecycle listeners', () => {
    const previous = makePlayer();
    render(previous).togglePlay();
    const regenerated = makePlayer();
    regenerated.playing = true;
    render(regenerated);
    expect(previous.playing).toBe(false);
    expect(previous.listenerCount()).toBe(0);
    expect(regenerated.playing).toBe(false);
    expect(regenerated.play).not.toHaveBeenCalled();
    expect(mockAppListeners.size).toBe(1);

    previous.pause.mockClear();
    render(regenerated).togglePlay();
    appState('background');
    expect(regenerated.playing).toBe(false);
    expect(previous.pause).not.toHaveBeenCalled();
  });

  it('keeps the selected timestamp when playback ends just as a reply opens', () => {
    const player = makePlayer();
    let openingReply = false;
    const playback = render(player, false, 1, undefined, false, () => !openingReply);
    playback.togglePlay();

    // Navigation claims the frame before the screen rerenders or loses focus.
    openingReply = true;
    player.pause();
    playback.seekTo(12);
    player.pause.mockClear();
    player.emit('playToEnd');
    expect(player.currentTime).toBe(12);
    expect(player.pause).not.toHaveBeenCalled();

    openingReply = false;
    playback.togglePlay();
    expect(player.currentTime).toBe(12);
    player.emit('playToEnd');
    expect(player.playing).toBe(false);
    expect(player.currentTime).toBe(0);
  });

  it('parks silently at the start after completion and replays by manual Play', () => {
    const player = makePlayer();
    render(player).togglePlay();
    player.currentTime = 38;
    player.playing = false;
    player.emit('playToEnd');
    expect(player.currentTime).toBe(0);
    expect(player.playing).toBe(false);
    expect(player.play).toHaveBeenCalledTimes(1);

    render(player).togglePlay();
    expect(player.playing).toBe(true);
    expect(player.currentTime).toBe(0);
    expect(player.play).toHaveBeenCalledTimes(2);
  });

  it('pauses and removes all owned listeners when the preview unmounts', () => {
    const player = makePlayer();
    render(player).togglePlay();
    unmount();
    expect(player.playing).toBe(false);
    expect(player.listenerCount()).toBe(0);
    expect(mockAppListeners.size).toBe(0);
    player.pause.mockClear();
    appState('background');
    expect(player.pause).not.toHaveBeenCalled();
  });

  it('pauses before expo-video releases its native handle during passive cleanup', () => {
    const player = makePlayer();
    render(player).togglePlay();
    expect(() =>
      unmount(() => {
        player.released = true;
      }),
    ).not.toThrow();
    expect(player.playing).toBe(false);
    expect(player.released).toBe(true);
    expect(player.listenerCount()).toBe(0);
    expect(mockAppListeners.size).toBe(0);
    // The fake enforces the native contract, rather than silently accepting calls after release.
    expect(() => player.pause()).toThrow('Native player has already been released');
  });
});
