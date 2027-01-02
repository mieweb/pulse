import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { VoiceoverTake } from '@mieweb/pulse-editor';

import type { Segment, VoiceoverTake as SavedTake } from '@/db/schema';
import { captureVoiceoverAnchor, stillVoiceoverAnchor } from '@/core/media/voiceover-placement';
import {
  readPictureLayout,
  savePictureLayout,
  type PictureLayout,
} from '@/core/media/voiceover-layout';
import { voiceoverPictureSignature } from '@/utils/segment-window';
import type { NewVoiceoverTake, VoiceoverRedo } from '@/db/voiceovers';

import {
  draftWriteFailureVersion,
  flushDraftWrites,
  hasPendingDraftWrites,
  trackDraftWrite,
} from './draft-writes';
import type { PreviewTransport } from './use-preview-transport';
import { useVoiceover } from './use-voiceover';

// Exercise the public hook controls and real session while controlling native capture and
// durable-write completions. These checks do not simulate microphone timing or native seeks.
let mockSlots: unknown[] = [];
let mockSlot = 0;
type Effect = { setup: () => void | (() => void); deps: readonly unknown[] };
let mockEffects: Effect[] = [];
let mountedEffects: { deps: readonly unknown[]; cleanup: void | (() => void) }[] = [];
function unmount() {
  for (const effect of mountedEffects) effect.cleanup?.();
  mountedEffects = [];
}
function mockUseState<T>(initial: T | (() => T)) {
  const index = mockSlot++;
  if (!(index in mockSlots)) {
    mockSlots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
  }
  return [
    mockSlots[index] as T,
    (next: T | ((before: T) => T)) => {
      mockSlots[index] =
        typeof next === 'function' ? (next as (before: T) => T)(mockSlots[index] as T) : next;
    },
  ] as const;
}
function mockUseRef<T>(initial: T) {
  const index = mockSlot++;
  if (!(index in mockSlots)) mockSlots[index] = { current: initial };
  return mockSlots[index] as { current: T };
}
jest.mock('react', () => ({
  useState: mockUseState,
  useRef: mockUseRef,
  useMemo: (calculate: () => unknown) => calculate(),
  useEffect: (setup: Effect['setup'], deps: Effect['deps']) => mockEffects.push({ setup, deps }),
  useLayoutEffect: (effect: () => void) => effect(),
}));
jest.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
const mockCallActive = jest.fn(() => false);
let mockCallChanged: ((event: { isActive: boolean }) => void) | undefined;
jest.mock('../../../modules/expo-call-detector/src/CallDetectorModule', () => ({
  isCallActive: () => mockCallActive(),
  addListener: (_event: string, listener: typeof mockCallChanged) => {
    mockCallChanged = listener;
    return { remove: () => (mockCallChanged = undefined) };
  },
}));
let mockTakes: unknown[] = [];
let stillId: string | undefined;
let extendBeat = false;
let lastFrameOf: ((index: number) => number) | undefined;
let segments: Segment[];
const defaultLayout = { starts: [0, 5200], totalMs: 30000 };
let layout: PictureLayout;
let mockSavedLayout: string | undefined;
const mockRememberLayout = jest.fn<typeof import('@/db/voiceovers').rememberVoiceoverLayout>();
jest.mock('drizzle-orm/expo-sqlite', () => ({
  useLiveQuery: (q: string) => ({
    data: q === 'takes' ? mockTakes : [{ voiceoverLayout: mockSavedLayout }],
  }),
}));
const mockMute = jest.fn<typeof import('@/db/voiceovers').setVoiceoverTakeMuted>();
const mockAddTake = jest.fn<(input: NewVoiceoverTake) => Promise<unknown>>();
const mockUndoTake =
  jest.fn<(draftId: string, retain: true, takeId?: string) => Promise<VoiceoverRedo | null>>();
jest.mock('@/db/voiceovers', () => ({
  setVoiceoverTakeMuted: (...args: Parameters<typeof mockMute>) => mockMute(...args),
  voiceoverTakesQuery: () => 'takes',
  voiceoverSettingsQuery: () => 'settings',
  rememberVoiceoverLayout: (...args: Parameters<typeof mockRememberLayout>) =>
    mockRememberLayout(...args),
  addVoiceoverTake: (input: NewVoiceoverTake) => mockAddTake(input),
  undoVoiceoverTake: (draftId: string, retain: true, takeId?: string) =>
    mockUndoTake(draftId, retain, takeId),
}));
jest.mock('@/features/transcription/clip-queue', () => ({ setVoiceoverQueuePaused: () => {} }));
jest.mock('@/db/drafts', () => ({}));
jest.mock('@/utils/audio-session', () => ({ claimAudioSession: () => {} }));
jest.mock('@/utils/file-store', () => ({ deleteQuietly: () => {}, absolutize: (s: string) => s }));

const take: VoiceoverTake = {
  uri: 'file:///capture.caf',
  startMs: 3534,
  endMs: 5534,
  sourceStartMs: 15,
  durationMs: 2020,
  pressToPlaybackMs: 4,
  pressToCaptureMs: 2,
  stopAlignmentMs: 0,
  audioVideoOffsetMs: 0,
};
function redoReceipt(id: string, recordStartMs: number, startMs = recordStartMs) {
  const removed = {
    id,
    recordStartMs,
    startMs,
    trimStartMs: 0,
    trimEndMs: 2000,
    durationMs: 2000,
    playbackRate: 1,
  } as SavedTake;
  return {
    removed,
    playheadMs: startMs,
    redo: jest.fn<VoiceoverRedo['redo']>().mockResolvedValue(removed),
    discard: jest.fn<VoiceoverRedo['discard']>().mockResolvedValue(undefined),
  };
}
function clip(id: string, durationMs: number): Segment {
  return { id, originalFilename: `${id}.mp4`, durationMs } as Segment;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function drain() {
  await new Promise<void>((done) => setImmediate(done));
}
function controller(position: number) {
  const ctl = {
    lastMs: position,
    totalMs: 30000,
    getPlayheadMs: jest.fn<() => number>((): number => ctl.lastMs),
    onTime: jest.fn((ms: number, _playing: boolean) => {
      ctl.lastMs = ms;
    }),
    onStatus: jest.fn(),
    beginBeatRecording: jest.fn(),
    endBeatRecording: jest.fn(),
    dragging: false,
    inflight: false,
    pending: null,
    afterBuild: null,
    seeking: () => false,
    pause: jest.fn(),
    endTrim: jest.fn<(ms: number) => void>((ms) => {
      ctl.lastMs = ms;
    }),
    seekTo: jest.fn<(ms: number) => void>((ms) => {
      ctl.lastMs = ms;
    }),
    waitUntilSettled: jest.fn(async () => true),
    ref: {
      prepareVoiceover: jest.fn(async () => {}),
      startVoiceover: jest.fn(async () => 3500),
      stopVoiceover: jest.fn(async () => take),
      cancelVoiceover: jest.fn(),
    },
  };
  return ctl;
}
function render(
  ctl: ReturnType<typeof controller>,
  enabled = true,
  timing = { measuredPicture: false, hasTimedOverlays: false, hasFrameCard: false },
) {
  mockSlot = 0;
  mockEffects = [];
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Controlled hook harness without a native renderer.
  const voiceover = useVoiceover(
    'draft',
    ctl as unknown as PreviewTransport['ctl'],
    enabled,
    true,
    layout,
    segments,
    timing,
    stillId,
    extendBeat,
    lastFrameOf,
  );
  mockEffects.forEach(({ setup, deps }, index) => {
    const previous = mountedEffects[index];
    if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
    previous?.cleanup?.();
    mountedEffects[index] = { deps, cleanup: setup() };
  });
  return voiceover;
}
async function mount(ctl: ReturnType<typeof controller>) {
  render(ctl);
  await drain();
  return render(ctl);
}
beforeEach(() => {
  stillId = undefined;
  extendBeat = false;
  lastFrameOf = undefined;
  mockTakes = [];
  segments = [];
  layout = defaultLayout;
  mockSavedLayout = undefined;
  mockSlots = [];
  jest.clearAllMocks();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockAddTake.mockImplementation(async (input) => ({ ...input, id: 'saved' }));
  mockUndoTake.mockResolvedValue(null);
});
afterEach(() => {
  unmount();
  jest.restoreAllMocks();
});

it('refreshes the measured slots after a reorder with just a frame card and no narration', () => {
  const ctl = controller(0);
  const first = clip('a', 1000);
  const second = clip('b', 2000);
  mockSavedLayout = savePictureLayout([first, second], { starts: [0, 990], totalMs: 2970 });
  segments = [second, first];
  layout = { starts: [0, 1980], totalMs: 2970, frameMs: [1000 / 30, 40] };
  const timing = { measuredPicture: true, hasTimedOverlays: false, hasFrameCard: true };
  expect(readPictureLayout(segments, mockSavedLayout)).toBeUndefined();
  render(ctl, false, { ...timing, measuredPicture: false });
  render(ctl, false, { ...timing, hasFrameCard: false });
  expect(mockRememberLayout).not.toHaveBeenCalled();
  render(ctl, false, timing);
  expect(mockRememberLayout).toHaveBeenCalledWith('draft', savePictureLayout(segments, layout));
  mockSavedLayout = mockRememberLayout.mock.calls[0][1];
  expect(readPictureLayout(segments, mockSavedLayout)).toEqual(layout);
  render(ctl, false, timing);
  // An editor reopened with a cold frame-rate cache must not erase the measured rates.
  layout = { ...layout, frameMs: [1000 / 30, NaN] };
  render(ctl, false, timing);
  expect(mockRememberLayout).toHaveBeenCalledTimes(1);
});

it('explains an Android preview refusal at 22 seconds and keeps the native trace in Debug logs', async () => {
  const ctl = controller(22000);
  const failure = new Error(
    'Jb.c: Wait for the preview to finish loading before recording.\n\tat Jb.d.start(SourceFile:42)',
  );
  ctl.ref.startVoiceover.mockRejectedValueOnce(failure);
  const controls = await mount(ctl);
  controls.press();
  // The touch can end before the native rejection reaches JS, leaving the UI in Saving.
  controls.release();
  await drain();
  const failed = render(ctl);
  expect(failed.phase).toBe('failed');
  expect(failed.error).toBe(
    'The preview isn’t ready. Play briefly, pause where you want to start, then tap Retry.',
  );
  expect(console.warn).toHaveBeenCalledWith('[record voiceover]', {
    stage: 'start',
    recordStartMs: 22000,
    playheadMs: 22000,
  });
  expect(console.warn).toHaveBeenCalledWith('[record voiceover]', failure);
  expect(ctl.ref.stopVoiceover).not.toHaveBeenCalled();
  expect(mockAddTake).not.toHaveBeenCalled();
  failed.retry();
  await drain();
  expect(render(ctl)).toMatchObject({ phase: 'ready', error: null });
});

it('explains a missing first video frame when recording is interrupted', async () => {
  const ctl = controller(22304);
  const vo = await mount(ctl);
  vo.press();
  await drain();
  vo.onStatus({
    ready: true,
    durationMs: 26450,
    clipStartsMs: [0, 20828],
    error: 'No new video frame arrived to sync narration.',
  });
  await drain();
  expect(render(ctl)).toMatchObject({
    phase: 'failed',
    error:
      'The picture didn’t advance in time to sync narration. Move to where the video changes, then tap Retry.',
  });
  expect(mockAddTake).not.toHaveBeenCalled();
});

it.each([
  ['Waiting for the selected frame.', 'The preview hasn’t reached the playhead.'],
  ['Buffering video.', 'The video is buffering.'],
  ['Player unavailable.', 'The video preview is unavailable.'],
  ['Loading the edited picture.', 'Pulse is still updating the preview.'],
  ['Restoring normal speed.', 'Pulse is restoring normal playback speed.'],
  ['Finishing the previous take.', 'Pulse is finishing the previous take.'],
])(
  'explains a native preview delay without showing the stack (%s)',
  async (reason, explanation) => {
    const ctl = controller(22632);
    ctl.ref.startVoiceover.mockRejectedValueOnce(
      new Error(
        `Jb.c: Wait for the preview to finish loading before recording. ${reason}\n\tat unknown(SourceFile:1)`,
      ),
    );
    (await mount(ctl)).press();
    await drain();
    expect(render(ctl).error).toEqual(expect.stringContaining(explanation));
    expect(render(ctl).error).not.toMatch(/Jb\.c|SourceFile/);
  },
);

it.each([
  ['prepare', 'Pulse couldn’t prepare the microphone. Check microphone access, then tap Retry.'],
  ['start', 'Narration couldn’t start. Pause the preview, then tap Retry.'],
  ['stop', 'Pulse couldn’t finish recording this take. Tap Retry and record it again.'],
  ['save', 'Pulse couldn’t save this take. Tap Retry to save it without recording again.'],
])('keeps a technical %s failure out of the narration panel', async (stage, message) => {
  const ctl = controller(22000);
  const failure = new Error('Jb.c: /private/audio.wav\n\tat unknown(SourceFile:42)');
  if (stage === 'prepare') ctl.ref.prepareVoiceover.mockRejectedValueOnce(failure);
  if (stage === 'start') ctl.ref.startVoiceover.mockRejectedValueOnce(failure);
  if (stage === 'stop') ctl.ref.stopVoiceover.mockRejectedValueOnce(failure);
  if (stage === 'save') mockAddTake.mockRejectedValueOnce(failure);
  const controls = await mount(ctl);
  controls.press();
  controls.release();
  await drain();
  expect(render(ctl)).toMatchObject({ phase: 'failed', error: message });
});

it('tells the user to wait for an unfinished seek before tapping Retry', async () => {
  const ctl = controller(22000);
  ctl.seeking = () => true;
  (await mount(ctl)).press();
  await drain();
  expect(render(ctl).error).toBe(
    'The preview is still finding your spot. Wait a moment, then tap Retry.',
  );
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
});

it.each([0, 3512.375])(
  'saves the visible Record position %s separately from native playback and sample positions',
  async (position) => {
    const ctl = controller(position);
    const voiceover = await mount(ctl);
    voiceover.press();
    // Playback and later seeking must not replace the position captured by the press.
    ctl.lastMs = 5000;
    voiceover.release();
    await drain();

    expect(mockAddTake).toHaveBeenCalledWith({
      draftId: 'draft',
      cacheUri: take.uri,
      startMs: take.startMs,
      recordStartMs: position,
      durationMs: take.durationMs,
      trimStartMs: take.sourceStartMs,
      trimEndMs: 2015,
      layout: defaultLayout,
      pictureSignature: voiceoverPictureSignature(segments),
    });
    expect(ctl.endTrim).toHaveBeenCalledWith(take.endMs);
    expect(render(ctl).phase).toBe('ready');
  },
);

it('waits for a released take to save before Undo seeks its first audible sample', async () => {
  const position = 3512.375;
  const ctl = controller(position);
  const saved = deferred<void>();
  mockAddTake.mockImplementationOnce(async (input) => {
    await saved.promise;
    return { ...input, id: 'saved' };
  });
  mockUndoTake.mockResolvedValueOnce(redoReceipt('saved', position, take.startMs));
  let voiceover = await mount(ctl);
  voiceover.press();
  voiceover.release();
  await drain();
  voiceover = render(ctl);
  expect(voiceover.phase).toBe('saving');
  voiceover.undo();
  await drain();
  expect(mockUndoTake).not.toHaveBeenCalled();
  expect(ctl.seekTo).not.toHaveBeenCalled();

  saved.resolve();
  await drain();
  expect(mockUndoTake).toHaveBeenCalledWith('draft', true, 'saved');
  expect(ctl.seekTo).toHaveBeenCalledWith(take.startMs, { allowEnd: true });
  expect(ctl.lastMs).toBe(take.startMs);
  expect(ctl.waitUntilSettled).toHaveBeenCalledTimes(2);
  expect(render(ctl).mixBusy).toBe(false);
});

it('retries a failed durable save using the original Record position after the playhead moves', async () => {
  const position = 3512.375;
  const ctl = controller(position);
  const failures = draftWriteFailureVersion('draft');
  mockAddTake.mockRejectedValueOnce(new Error('disk full'));
  let voiceover = await mount(ctl);
  voiceover.press();
  voiceover.release();
  await drain();
  voiceover = render(ctl);
  expect(voiceover.phase).toBe('failed');
  expect(voiceover.error).toBe('Storage is full. Free up space, then tap Retry to save this take.');
  expect(draftWriteFailureVersion('draft')).toBe(failures);
  ctl.lastMs = 12000;
  voiceover.retry();
  await drain();

  expect(mockAddTake).toHaveBeenCalledTimes(2);
  expect(mockAddTake.mock.calls[0][0].recordStartMs).toBe(position);
  expect(mockAddTake.mock.calls[1]).toEqual(mockAddTake.mock.calls[0]);
  expect(ctl.ref.startVoiceover).toHaveBeenCalledTimes(1);
  expect(render(ctl).phase).toBe('ready');
});

it('leaves Voiceover for the picture only when the selected retake has no unfinished recording', async () => {
  const ctl = controller(3500);
  const original = redoReceipt('original', 3000);
  mockTakes = [original.removed];
  const pending = deferred<never>();
  mockAddTake.mockReturnValueOnce(pending.promise);
  const controls = await mount(ctl);
  controls.selectCorrection('original', 3500);
  controls.press();
  // The gesture still holds its pre-press controls until React rerenders.
  expect(controls.leaveForPicture()).toBe(false);
  await drain();
  expect(controls.leaveForPicture()).toBe(false);
  controls.release();
  await drain();
  expect(controls.leaveForPicture()).toBe(false);
  pending.reject(new Error('disk full'));
  await drain();
  expect(render(ctl)).toMatchObject({ phase: 'failed', selectedTakeId: 'original' });
  expect(controls.leaveForPicture()).toBe(false);
  controls.retry();
  await drain();
  expect(render(ctl).phase).toBe('ready');
  expect(controls.leaveForPicture()).toBe(true);
  expect(render(ctl).selectedTakeId).toBeUndefined();
});

it('snapshots the displayed playback position even when the last native progress report is older', async () => {
  const ctl = controller(3400);
  const displayedPosition = 3478.25;
  ctl.getPlayheadMs.mockReturnValueOnce(displayedPosition);
  const voiceover = await mount(ctl);
  voiceover.press();
  ctl.lastMs = 5000;
  voiceover.release();
  await drain();

  expect(ctl.getPlayheadMs).toHaveBeenCalledTimes(1);
  expect(mockAddTake).toHaveBeenCalledWith(
    expect.objectContaining({ recordStartMs: displayedPosition, startMs: take.startMs }),
  );
});

it('preserves the correction and target beat across a failed save and retry', async () => {
  const ctl = controller(3500);
  mockTakes = [
    {
      id: 'older',
      filename: 'older.caf',
      startMs: 3000,
      trimStartMs: 0,
      trimEndMs: 5000,
      playbackRate: 1,
    },
  ];
  let vo = await mount(ctl);
  vo.setFitEnabled(true);
  vo = render(ctl);
  mockAddTake.mockRejectedValueOnce(new Error('disk full'));
  vo.press();
  vo.release();
  await drain();
  expect(render(ctl).phase).toBe('failed');
  ctl.lastMs = 21000;
  render(ctl).retry();
  await drain();
  const expectedRate = (2015 - take.sourceStartMs) / (5200 - take.startMs);
  expect(mockAddTake.mock.calls[0][0]).toMatchObject({
    replaceTakeId: 'older',
    playbackRate: expectedRate,
  });
  expect(mockAddTake.mock.calls[1]).toEqual(mockAddTake.mock.calls[0]);
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(false);
  expect(ctl.endTrim).toHaveBeenCalledWith(5200);
});

it('redoes successive undos in reverse order and selects the restored audio at its end', async () => {
  const ctl = controller(16000);
  const later = redoReceipt('later', 10000, 10006);
  const earlier = redoReceipt('earlier', 0, 5);
  mockUndoTake.mockResolvedValueOnce(later).mockResolvedValueOnce(earlier);
  let vo = await mount(ctl);
  expect(vo.hasRedo).toBe(false);
  vo.undo();
  await drain();
  vo = render(ctl);
  expect(vo.canRedo).toBe(true);
  vo.undo();
  await drain();
  render(ctl).redo();
  await drain();
  expect(ctl.lastMs).toBe(2005);
  expect(render(ctl)).toMatchObject({ selectedTakeId: 'earlier', canRedo: true });
  expect(earlier.redo).toHaveBeenCalledTimes(1);
  expect(later.redo).not.toHaveBeenCalled();

  render(ctl).redo();
  await drain();
  expect(ctl.lastMs).toBe(12006);
  vo = render(ctl);
  expect(vo).toMatchObject({ selectedTakeId: 'later', canRedo: false, hasRedo: false });
  // Starting a recording here uses the take beginning at this shared edge.
  mockTakes = [
    later.removed,
    { ...later.removed, id: 'next', startMs: 12006, recordStartMs: 12006 },
  ];
  vo = render(ctl);
  vo.press();
  vo.release();
  await drain();
  expect(mockAddTake).toHaveBeenCalledWith(expect.objectContaining({ replaceTakeId: 'next' }));
});

it('locks duplicate redo taps and preserves the receipt for retry after a failed write', async () => {
  const ctl = controller(0);
  const receipt = redoReceipt('again', 7000);
  mockUndoTake.mockResolvedValueOnce(receipt);
  let vo = await mount(ctl);
  vo.undo();
  await drain();
  vo = render(ctl);
  const failures = draftWriteFailureVersion('draft');
  receipt.redo.mockRejectedValueOnce(new Error('disk full'));
  vo.redo();
  vo.redo();
  vo.press();
  expect(render(ctl).busy).toBe(true);
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
  await drain();
  vo = render(ctl);
  expect(vo.error).toBe('disk full');
  expect(draftWriteFailureVersion('draft')).toBe(failures);
  expect(vo.canRedo).toBe(true);
  expect(receipt.redo).toHaveBeenCalledTimes(1);
  vo.redo();
  await drain();
  expect(render(ctl)).toMatchObject({ hasRedo: false, selectedTakeId: 'again', error: null });
});

it('keeps redo after a failed recording save, and drops its files when the retry commits', async () => {
  const ctl = controller(1000);
  const receipt = redoReceipt('undone', 1000);
  mockUndoTake.mockResolvedValueOnce(receipt);
  const vo = await mount(ctl);
  vo.undo();
  await drain();
  mockAddTake.mockRejectedValueOnce(new Error('disk full'));
  const recording = render(ctl);
  recording.press();
  recording.release();
  await drain();
  expect(render(ctl).hasRedo).toBe(true);
  expect(receipt.discard).not.toHaveBeenCalled();
  render(ctl).retry();
  await drain();
  expect(render(ctl).hasRedo).toBe(false);
  expect(receipt.discard).toHaveBeenCalledTimes(1);
});

it('releases an Undo receipt whose durable write completes after the editor closes', async () => {
  const ctl = controller(14000);
  const undo = deferred<VoiceoverRedo>();
  const receipt = redoReceipt('undone', 2000);
  mockUndoTake.mockReturnValueOnce(undo.promise);
  const vo = await mount(ctl);
  vo.undo();
  await drain();
  unmount();
  undo.resolve(receipt);
  await drain();
  expect(receipt.discard).toHaveBeenCalledTimes(1);
  expect(ctl.seekTo).not.toHaveBeenCalled();
});

it('drops obsolete forward history without moving the playhead onto an unrelated take', async () => {
  const ctl = controller(14000);
  const newer = redoReceipt('newer', 4000);
  const older = redoReceipt('older', 1000);
  mockUndoTake.mockResolvedValueOnce(newer).mockResolvedValueOnce(older);
  const vo = await mount(ctl);
  vo.undo();
  await drain();
  render(ctl).undo();
  await drain();
  ctl.lastMs = 12000;
  older.redo.mockResolvedValueOnce(null);
  render(ctl).redo();
  await drain();
  expect(ctl.lastMs).toBe(12000);
  expect(newer.discard).toHaveBeenCalledTimes(1);
  expect(render(ctl)).toMatchObject({ hasRedo: false, selectedTakeId: undefined });
});

it('retains Redo when Voiceover closes and discards its source on editor exit', async () => {
  const ctl = controller(1500);
  const receipt = redoReceipt('undone', 3100);
  mockUndoTake.mockResolvedValueOnce(receipt);
  await mount(ctl);
  render(ctl).undo();
  await drain();
  render(ctl).selectCorrection('another-take', 9000);
  render(ctl, false);
  expect(render(ctl, false).selectedTakeId).toBeUndefined();
  expect(receipt.discard).not.toHaveBeenCalled();

  render(ctl);
  await drain();
  expect(render(ctl).canRedo).toBe(true);
  unmount();
  expect(receipt.discard).toHaveBeenCalledTimes(1);
});

it('undoes the scrubbed take and selects the surviving audio at its actual start for the next Undo', async () => {
  const ctl = controller(7500);
  const target = redoReceipt('target', 4800, 5000);
  const newest = redoReceipt('newest', 12000);
  const original = redoReceipt('under', 4850);
  mockTakes = [target.removed, newest.removed];
  mockUndoTake.mockResolvedValueOnce(target);
  const vo = await mount(ctl);
  ctl.lastMs = 5100;
  vo.selectAt(5100);
  expect(render(ctl).selectedTakeId).toBe('target');
  render(ctl).undo();
  await drain();
  expect(mockUndoTake).toHaveBeenCalledWith('draft', true, 'target');
  mockTakes = [original.removed, newest.removed];
  expect(ctl.lastMs).toBe(5000);
  expect(render(ctl).selectedTakeId).toBe('under');
  mockUndoTake.mockResolvedValueOnce(original);
  render(ctl).undo();
  await drain();
  expect(mockUndoTake).toHaveBeenLastCalledWith('draft', true, 'under');
  expect(ctl.lastMs).toBe(4850);
});

it('uses the fitted retained end for Redo and keeps the restored take selected for the next Undo', async () => {
  const ctl = controller(500);
  const earlier = redoReceipt('earlier', 1000);
  Object.assign(earlier.removed, { trimStartMs: 300, trimEndMs: 1550, playbackRate: 1.25 });
  const next = redoReceipt('next', 2000);
  mockTakes = [next.removed, earlier.removed];
  const vo = await mount(ctl);
  mockUndoTake.mockResolvedValueOnce(earlier);
  vo.undo();
  await drain();
  expect(mockUndoTake).toHaveBeenLastCalledWith('draft', true, 'earlier');
  render(ctl).redo();
  await drain();
  expect(ctl.lastMs).toBe(2000);
  expect(render(ctl).selectedTakeId).toBe('earlier');
  // A fast Undo can beat the restored row’s live-query notification.
  mockTakes = [next.removed];
  render(ctl).undo();
  await drain();
  expect(mockUndoTake).toHaveBeenLastCalledWith('draft', true, 'earlier');
  render(ctl).selectAt(2000);
  expect(render(ctl).selectedTakeId).toBe('next');
});

it('clips the restored take end to the video duration', async () => {
  const ctl = controller(29000);
  const long = redoReceipt('long', 29000);
  mockUndoTake.mockResolvedValueOnce(long);
  const vo = await mount(ctl);
  vo.undo();
  await drain();
  render(ctl).redo();
  await drain();
  expect(ctl.seekTo).toHaveBeenLastCalledWith(30000, { allowEnd: true });
  expect(render(ctl).selectedTakeId).toBe('long');
});

it('undoes at the shifted beat and redoes at the current audio end after another picture edit', async () => {
  const lead = clip('lead', 5000);
  const beat = clip('beat', 6000);
  const receipt = redoReceipt('narration', 5900, 6000);
  receipt.removed.pictureAnchor = captureVoiceoverAnchor(receipt.removed, [lead, beat]);
  mockTakes = [receipt.removed];
  mockUndoTake.mockResolvedValueOnce(receipt);
  segments = [{ ...lead, durationMs: 2000 }, beat];
  layout = { starts: [0, 2000], totalMs: 8000 };
  const ctl = controller(3600);
  const vo = await mount(ctl);
  vo.undo();
  await drain();
  expect(mockUndoTake).toHaveBeenLastCalledWith('draft', true, 'narration');
  expect(ctl.lastMs).toBe(3000);

  mockTakes = [];
  segments = [beat];
  layout = { starts: [0], totalMs: 6000 };
  render(ctl).redo();
  await drain();
  expect(ctl.lastMs).toBe(3000);
  expect(render(ctl).selectedTakeId).toBe('narration');
});

it('retakes from the microphone source window for a second surviving piece', async () => {
  const first = clip('first', 1000);
  const middle = clip('removed', 1000);
  const last = clip('last', 1000);
  const target = redoReceipt('narration', 0).removed;
  Object.assign(target, { durationMs: 3100, trimStartMs: 100, trimEndMs: 3100 });
  target.pictureAnchor = captureVoiceoverAnchor(target, [first, middle, last]);
  mockTakes = [target];
  segments = [first, last];
  layout = { starts: [0, 1000], totalMs: 2000 };
  const ctl = controller(1100);
  ctl.totalMs = 2000;
  ctl.ref.stopVoiceover.mockResolvedValueOnce({
    ...take,
    startMs: 1100,
    endMs: 1600,
    durationMs: 500,
    sourceStartMs: 0,
  });
  const vo = await mount(ctl);
  expect(vo.takes).toHaveLength(1);
  expect(vo.takes[0].parts).toHaveLength(2);
  vo.press();
  vo.release();
  await drain();
  expect(mockAddTake).toHaveBeenCalledWith(
    expect.objectContaining({
      replaceTakeId: 'narration',
      replaceSourceMs: 2200,
      replaceSnapshot: { startMs: 0, trimStartMs: 100, trimEndMs: 3100, playbackRate: 1 },
      pictureSignature: voiceoverPictureSignature(segments),
    }),
  );
});

it('never uses an absent beat for the gap fallback or moves the cursor when its recording is redone', async () => {
  const early = clip('early', 5000);
  const late = clip('late', 5000);
  const visible = redoReceipt('visible', 1000);
  const hidden = redoReceipt('hidden', 6000);
  for (const receipt of [visible, hidden]) {
    receipt.removed.pictureAnchor = captureVoiceoverAnchor(receipt.removed, [early, late]);
  }
  segments = [early];
  layout = { starts: [0], totalMs: 5000 };
  mockTakes = [visible.removed, hidden.removed];
  mockUndoTake.mockResolvedValueOnce(visible);
  const ctl = controller(4400);
  const vo = await mount(ctl);
  expect(vo.takes.map((t) => t.id)).toEqual(['visible']);
  vo.undo();
  await drain();
  expect(mockUndoTake).toHaveBeenLastCalledWith('draft', true, 'visible');
  expect(ctl.lastMs).toBe(1000);

  segments = [late];
  mockTakes = [hidden.removed];
  ctl.lastMs = 4200;
  ctl.seekTo.mockClear();
  render(ctl).redo();
  await drain();
  expect(visible.redo).toHaveBeenCalledTimes(1);
  expect(ctl.seekTo).not.toHaveBeenCalled();
  expect(ctl.lastMs).toBe(4200);
  expect(render(ctl).selectedTakeId).toBeUndefined();
});

it('selects the audible take during playback and on its final paused position', async () => {
  const ctl = controller(0);
  const first = redoReceipt('first', 1000);
  const second = redoReceipt('second', 3000);
  const last = redoReceipt('last', 6000);
  mockTakes = [first.removed, second.removed, last.removed];
  const vo = await mount(ctl);
  vo.onTime(1900, true);
  expect(render(ctl).selectedTakeId).toBe('first');
  render(ctl).onTime(3800, true);
  expect(render(ctl).selectedTakeId).toBe('second');
  render(ctl).onTime(3900, false);
  render(ctl).undo();
  await drain();
  expect(mockUndoTake).toHaveBeenCalledWith('draft', true, 'second');
});

it('toggles just the tapped take without preparing the microphone or changing the selection', async () => {
  const ctl = controller(12000);
  const first = redoReceipt('first', 1000).removed;
  const second = redoReceipt('second', 9000).removed;
  mockTakes = [first, { ...second, muted: true }];
  const editor = render(ctl, false);
  await editor.toggleTakeMute('second');
  expect(mockMute).toHaveBeenCalledWith('draft', 'second', false);
  await editor.toggleTakeMute('first');
  expect(mockMute).toHaveBeenLastCalledWith('draft', 'first', true);
  await editor.toggleTakeMute('removed');
  expect(mockMute).toHaveBeenCalledTimes(2);
  expect(ctl.seekTo).not.toHaveBeenCalled();
  expect(ctl.pause).toHaveBeenCalledTimes(2);
  expect(ctl.ref.prepareVoiceover).not.toHaveBeenCalled();
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
});

it('blocks recording until a pending take mute finishes, even before the panel re-renders', async () => {
  const ctl = controller(12000);
  mockTakes = [redoReceipt('first', 1000).removed];
  const vo = await mount(ctl);
  const write = deferred<void>();
  mockMute.mockReturnValueOnce(write.promise);
  const change = vo.toggleTakeMute('first');
  vo.press();
  await drain();
  expect(render(ctl).mixBusy).toBe(true);
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
  write.resolve();
  await change;
  expect(render(ctl).mixBusy).toBe(false);
});

it('blocks take mute from record press through save', async () => {
  const ctl = controller(12000);
  mockTakes = [redoReceipt('first', 1000).removed];
  const vo = await mount(ctl);
  vo.press();
  await vo.toggleTakeMute('first');
  await drain();
  await render(ctl).toggleTakeMute('first');
  render(ctl).release();
  await render(ctl).toggleTakeMute('first');
  await drain();
  expect(mockMute).not.toHaveBeenCalled();
});

it.each(['undo', 'mute'] as const)(
  'waits for earlier writes and preserves editor history on failed %s',
  async (action) => {
    const ctl = controller(12000);
    mockTakes = [redoReceipt('first', 1000).removed];
    const vo = await mount(ctl);
    const failures = draftWriteFailureVersion('draft');
    const earlier = deferred<void>();
    const write = deferred<never>();
    let muteResult: Promise<unknown> | undefined;
    void trackDraftWrite('draft', earlier.promise);
    if (action === 'undo') {
      mockUndoTake.mockReturnValueOnce(write.promise);
      vo.undo();
    } else {
      mockMute.mockReturnValueOnce(write.promise);
      muteResult = expect(vo.toggleTakeMute('first')).rejects.toThrow('draft is uploading');
      expect(render(ctl).mixBusy).toBe(true);
    }
    await drain();
    const mutate = action === 'undo' ? mockUndoTake : mockMute;
    const exit = flushDraftWrites();
    const callsBeforeEarlierWriteSettled = mutate.mock.calls.length;
    earlier.resolve();
    await drain();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(hasPendingDraftWrites('draft')).toBe(true);
    write.reject(new Error('draft is uploading'));
    await exit;
    await drain();
    if (action === 'mute') {
      // The editor displays this error even when Narrate is closed.
      await muteResult;
      expect(render(ctl).mixBusy).toBe(false);
      expect(render(ctl).error).toBeNull();
    } else expect(render(ctl).error).toBe('draft is uploading');
    expect(draftWriteFailureVersion('draft')).toBe(failures);
    expect(callsBeforeEarlierWriteSettled).toBe(0);
  },
);

it('records a whole still from its start past the silent fallback, and can replace it with a short take', async () => {
  stillId = 'middle';
  segments = [
    clip('first', 3000),
    { ...clip(stillId, 3000), stillImage: 'middle.jpg' },
    clip('last', 3000),
  ];
  layout = { starts: [0, 3000, 6000], totalMs: 9000 };
  const ctl = controller(3700);
  ctl.totalMs = 9000;
  // The native clock begins at the displayed frame. Keep its seven seconds of audible
  // samples anchored at the beginning of the still, irrespective of that preview position.
  ctl.ref.stopVoiceover.mockResolvedValueOnce({
    ...take,
    startMs: 3700,
    endMs: 10700,
    sourceStartMs: 15,
    durationMs: 7020,
  });
  // Ordinary narration crosses this still. A still retake must only replace its own earlier take.
  mockTakes = [redoReceipt('across', 2500).removed];
  const vo = await mount(ctl);
  expect(vo.canUndo).toBe(false);
  vo.undo();
  expect(mockUndoTake).not.toHaveBeenCalled();
  vo.press();
  await drain();
  vo.onTime(9000, false);
  expect(render(ctl).phase).toBe('recording');
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(false, true);
  expect(ctl.beginBeatRecording).toHaveBeenCalledWith(3000, 6000);
  expect(ctl.ref.stopVoiceover).not.toHaveBeenCalled();
  vo.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0]).toMatchObject({
    stillSegmentId: stillId,
    startMs: 3000,
    recordStartMs: 3000,
    trimStartMs: 15,
    trimEndMs: 7015,
    durationMs: 7020,
    cacheUri: take.uri,
  });
  expect(mockAddTake.mock.calls[0][0]).not.toHaveProperty('replaceTakeId');
  expect(ctl.ref.prepareVoiceover).toHaveBeenCalledTimes(1);
  render(ctl).press();
  await drain();
  render(ctl).release();
  await drain();
  expect(mockAddTake.mock.calls[1][0]).toMatchObject({
    stillSegmentId: stillId,
    startMs: 3000,
    durationMs: take.durationMs,
    trimStartMs: take.sourceStartMs,
    trimEndMs: 2015,
  });
});

it('can narrate the last whole photo from the exact end only in This beat', async () => {
  segments = [clip('video', 3000), { ...clip('photo', 3000), stillImage: 'photo.jpg' }];
  layout = { starts: [0, 3000], totalMs: 6000 };
  const ctl = controller(layout.totalMs);
  ctl.totalMs = layout.totalMs;
  const across = await mount(ctl);
  across.press();
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();

  extendBeat = true;
  stillId = 'photo';
  const held = render(ctl);
  held.press();
  await drain();
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(false, true);
  expect(ctl.beginBeatRecording).toHaveBeenCalledWith(3000, 6000);
  held.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0]).toMatchObject({
    stillSegmentId: 'photo',
    startMs: 3000,
    recordStartMs: 3000,
  });
});

it('uses the already-prepared microphone immediately after switching Extend beat or choosing another still', async () => {
  segments = [
    { ...clip('first', 3000), stillImage: 'first.jpg' },
    { ...clip('second', 3000), stillImage: 'second.jpg' },
  ];
  layout = { starts: [0, 3000], totalMs: 6000 };
  const ctl = controller(500);
  ctl.totalMs = layout.totalMs;
  await mount(ctl);

  // Toggle twice on the same frame and press immediately. Any second preparation
  // would still be outstanding when the user presses this control.
  for (const enabled of [true, false]) {
    extendBeat = enabled;
    stillId = enabled ? 'first' : undefined;
    expect(render(ctl).phase).toBe('ready');
  }
  const across = render(ctl);
  across.press();
  expect(ctl.ref.startVoiceover).toHaveBeenLastCalledWith(false);
  across.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0].stillSegmentId).toBeUndefined();

  ctl.lastMs = 500;
  extendBeat = true;
  stillId = 'first';
  render(ctl);
  ctl.lastMs = 3500;
  stillId = 'second';
  const held = render(ctl);
  held.press();
  expect(ctl.ref.startVoiceover).toHaveBeenLastCalledWith(false, true);
  await drain();
  held.release();
  await drain();
  expect(mockAddTake.mock.calls[1][0]).toMatchObject({
    stillSegmentId: 'second',
    startMs: 3000,
    recordStartMs: 3000,
  });
  expect(ctl.ref.prepareVoiceover).toHaveBeenCalledTimes(1);
  expect(ctl.ref.cancelVoiceover).not.toHaveBeenCalled();
  render(ctl, false);
  expect(ctl.ref.cancelVoiceover).toHaveBeenCalledTimes(1);
});

it('requires an active call to end before preparing and cancels an interrupted still take', async () => {
  segments = [{ ...clip('photo', 3000), stillImage: 'photo.jpg' }];
  layout = { starts: [0], totalMs: 3000 };
  stillId = 'photo';
  extendBeat = true;
  const ctl = controller(500);
  mockCallActive.mockReturnValueOnce(true);
  const failed = await mount(ctl);
  expect(failed.phase).toBe('failed');
  expect(failed.error).toBe('Finish the call before recording narration.');
  expect(ctl.ref.prepareVoiceover).not.toHaveBeenCalled();
  failed.retry();
  await drain();
  render(ctl).press();
  await drain();
  expect(render(ctl).phase).toBe('recording');
  mockCallChanged?.({ isActive: true });
  render(ctl).release();
  expect(render(ctl).phase).toBe('failed');
  expect(ctl.ref.cancelVoiceover).toHaveBeenCalledTimes(1);
  expect(mockAddTake).not.toHaveBeenCalled();
  render(ctl, false);
  expect(mockCallChanged).toBeUndefined();
});

it('can switch to a held picture while initial microphone preparation is pending', async () => {
  segments = [{ ...clip('photo', 3000), stillImage: 'photo.jpg' }];
  layout = { starts: [0], totalMs: 3000 };
  const ctl = controller(500);
  ctl.totalMs = layout.totalMs;
  const prepared = deferred<void>();
  ctl.ref.prepareVoiceover.mockReturnValueOnce(prepared.promise);
  render(ctl);

  extendBeat = true;
  stillId = 'photo';
  const loading = render(ctl);
  expect(loading.phase).toBe('preparing');
  loading.press();
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
  prepared.resolve();
  await drain();

  const held = render(ctl);
  held.press();
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(false, true);
  await drain();
  held.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0].stillSegmentId).toBe('photo');
  expect(ctl.ref.prepareVoiceover).toHaveBeenCalledTimes(1);
  expect(ctl.ref.cancelVoiceover).not.toHaveBeenCalled();
});

it('discards an early still release and waits for the recorder to exit before accepting the next hold', async () => {
  stillId = 'photo';
  segments = [{ ...clip(stillId, 3000), stillImage: 'photo.jpg' }];
  layout = { starts: [0], totalMs: 3000 };
  const ctl = controller(0);
  const vo = await mount(ctl);
  const starting = deferred<number>();
  ctl.ref.startVoiceover.mockReturnValueOnce(starting.promise);
  vo.press();
  vo.release();
  vo.press();
  expect(render(ctl).phase).toBe('preparing');
  expect(ctl.ref.startVoiceover).toHaveBeenCalledTimes(1);
  expect(ctl.ref.cancelVoiceover).toHaveBeenCalledTimes(1);
  expect(ctl.ref.prepareVoiceover).toHaveBeenCalledTimes(1);
  starting.reject(new Error('canceled recorder'));
  await drain();
  expect(render(ctl).phase).toBe('ready');
  expect(ctl.ref.stopVoiceover).not.toHaveBeenCalled();
  expect(mockAddTake).not.toHaveBeenCalled();

  vo.press();
  await drain();
  vo.release();
  await drain();
  expect(ctl.ref.stopVoiceover).toHaveBeenCalledTimes(1);
  expect(mockAddTake).toHaveBeenCalledTimes(1);
});

it('honors a still startup Cancel even if the microphone just started recording', async () => {
  stillId = 'photo';
  segments = [{ ...clip(stillId, 3000), stillImage: 'photo.jpg' }];
  layout = { starts: [0], totalMs: 3000 };
  const ctl = controller(0);
  const vo = await mount(ctl);
  vo.press();
  await drain();
  expect(render(ctl).phase).toBe('recording');
  vo.release(true);
  await drain();
  expect(render(ctl).phase).toBe('ready');
  expect(ctl.ref.cancelVoiceover).toHaveBeenCalledTimes(1);
  expect(ctl.ref.stopVoiceover).not.toHaveBeenCalled();
  expect(mockAddTake).not.toHaveBeenCalled();
});

function mixedPicture() {
  extendBeat = true;
  segments = [clip('video', 3000), { ...clip('still', 3000), stillImage: 'frame.jpg' }];
  segments.push(clip('following', 3000));
  layout = { starts: [0, 3000, 6000], totalMs: 9000 };
  const ctl = controller(1000);
  ctl.totalMs = layout.totalMs;
  return ctl;
}

const limitedStatus = { ready: true, durationMs: 3000, clipStartsMs: [0] };

it('only offers still Undo for the part of a mixed recording audible on the selected photo', async () => {
  const ctl = mixedPicture();
  ctl.lastMs = 3000;
  stillId = 'still';
  const mixed = {
    ...redoReceipt('mixed', 1000).removed,
    sequence: 1,
    durationMs: 5000,
    trimEndMs: 5000,
    pictureAnchor: stillVoiceoverAnchor(segments[1], 3000, segments, layout, 1000),
  };
  mockTakes = [mixed];
  expect((await mount(ctl)).selectedTakeId).toBe('mixed');
  // An across-beat punch-in kept only the prefix ending exactly at the still's cut.
  mockTakes = [{ ...mixed, trimEndMs: 2000 }];
  const onStill = render(ctl);
  expect(onStill.selectedTakeId).toBeUndefined();
  expect(onStill.canUndo).toBe(false);
  onStill.undo();
  await drain();
  expect(mockUndoTake).not.toHaveBeenCalled();
  extendBeat = false;
  stillId = undefined;
  ctl.lastMs = 1500;
  const receipt = redoReceipt('mixed', 1000);
  receipt.removed = { ...mixed, trimEndMs: 2000 };
  mockUndoTake.mockResolvedValueOnce(receipt);
  render(ctl).undo();
  await drain();
  expect(mockUndoTake).toHaveBeenCalledWith('draft', true, 'mixed');
  expect(render(ctl).canRedo).toBe(true);
  extendBeat = true;
  stillId = 'still';
  expect(render(ctl).canRedo).toBe(false);
});

it.each([2200, 3000, 4400, 9000])(
  'extends the starting video while its continuous native take ends at %s ms',
  async (endMs) => {
    const ctl = mixedPicture();
    ctl.ref.stopVoiceover.mockResolvedValueOnce({
      ...take,
      startMs: 1000,
      sourceStartMs: 0,
      durationMs: endMs - 1000,
      endMs,
    });
    const vo = await mount(ctl);
    vo.press();
    expect(vo.canChangeRecording()).toBe(false);
    expect(render(ctl).previewBeatCount).toBe(1);
    expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
    vo.onStatus(limitedStatus);
    expect(ctl.onStatus).not.toHaveBeenCalled();
    await new Promise((done) => setTimeout(done, 30));
    expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(true);
    expect(ctl.beginBeatRecording).toHaveBeenCalledWith(1000, 3000);
    vo.onTime(3000, false);
    expect(render(ctl).phase).toBe('recording');
    expect(ctl.ref.stopVoiceover).not.toHaveBeenCalled();
    vo.release();
    await drain();
    const written = mockAddTake.mock.calls[0][0];
    expect(written.stillSegmentId).toBeUndefined();
    expect(written).toMatchObject({
      extendVideoSegmentId: 'video',
      recordStartMs: 1000,
      startMs: 1000,
      trimEndMs: endMs - 1000,
      layout,
    });
    expect(render(ctl).previewBeatCount).toBeUndefined();
    vo.onStatus(limitedStatus);
    expect(ctl.onStatus).not.toHaveBeenCalled();
    vo.onStatus({ ...limitedStatus, durationMs: 9000, clipStartsMs: [0, 3000, 6000] });
    expect(ctl.onStatus).toHaveBeenCalledTimes(1);
  },
);

it('keeps the last native reason when a temporary beat preview times out', async () => {
  const ctl = mixedPicture();
  const vo = await mount(ctl);
  const refusal = new Error(
    'Wait for the preview to finish loading before recording. Buffering video.',
  );
  ctl.ref.startVoiceover.mockRejectedValue(refusal);
  jest.useFakeTimers();
  try {
    vo.press();
    vo.onStatus(limitedStatus);
    await jest.advanceTimersByTimeAsync(5100);
    expect(render(ctl)).toMatchObject({
      phase: 'failed',
      error: expect.stringContaining('The video is buffering.'),
      previewBeatCount: undefined,
    });
    expect(console.warn).toHaveBeenCalledWith('[record voiceover]', refusal);
    expect(mockAddTake).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it('releases the temporary picture and the microphone when a hold ends during the preview swap', async () => {
  const ctl = mixedPicture();
  const vo = await mount(ctl);
  vo.press();
  vo.release();
  vo.onStatus(limitedStatus);
  await new Promise((done) => setTimeout(done, 30));
  expect(render(ctl).previewBeatCount).toBeUndefined();
  expect(render(ctl).canChangeRecording()).toBe(true);
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
  expect(mockAddTake).not.toHaveBeenCalled();
});

it('keeps recording after the last video ends without swapping the native composition', async () => {
  const ctl = mixedPicture();
  ctl.lastMs = 7000;
  const vo = await mount(ctl);
  vo.press();
  await drain();
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(true);
  expect(ctl.beginBeatRecording).toHaveBeenCalledWith(7000, 9000);
  expect(render(ctl).previewBeatCount).toBeUndefined();
  vo.onTime(9000, false);
  expect(ctl.ref.stopVoiceover).not.toHaveBeenCalled();
  vo.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0]).toMatchObject({ extendVideoSegmentId: 'following' });
});

it('records from the displayed final video frame even when no further moving frame is available', async () => {
  const ctl = mixedPicture();
  ctl.lastMs = 8999;
  lastFrameOf = () => 8966.667;
  const vo = await mount(ctl);
  vo.press();
  await drain();
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(false, true);
  expect(ctl.beginBeatRecording).toHaveBeenCalledWith(8999, 9000);
  vo.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0]).toMatchObject({
    extendVideoSegmentId: 'following',
    startMs: 8999,
  });
});

it('records all the way across the same still with Extend beat switched off', async () => {
  const ctl = mixedPicture();
  extendBeat = false;
  const vo = await mount(ctl);
  vo.press();
  await drain();
  expect(ctl.ref.startVoiceover).toHaveBeenCalledWith(false);
  expect(render(ctl).previewBeatCount).toBeUndefined();
  vo.release();
  await drain();
  expect(mockAddTake.mock.calls[0][0].stillSegmentId).toBeUndefined();
});

it('keeps an out-of-date still target from resizing the wrong shot after a scrub', async () => {
  const ctl = mixedPicture();
  stillId = 'still';
  const vo = await mount(ctl);
  vo.press();
  expect(ctl.ref.startVoiceover).not.toHaveBeenCalled();
  expect(ctl.seekTo).toHaveBeenCalledWith(1000, { allowEnd: true });
});

it('waits for the full native picture before recording across beats immediately after an extended take', async () => {
  const ctl = mixedPicture();
  const vo = await mount(ctl);
  vo.press();
  vo.onStatus(limitedStatus);
  await new Promise((done) => setTimeout(done, 30));
  vo.release();
  await drain();

  extendBeat = false;
  ctl.lastMs = 1000;
  const across = render(ctl);
  across.press();
  expect(ctl.ref.startVoiceover.mock.calls).toEqual([[true]]);
  across.onStatus(limitedStatus);
  await new Promise((done) => setTimeout(done, 30));
  expect(ctl.ref.startVoiceover.mock.calls).toEqual([[true]]);
  across.onStatus({ ...limitedStatus, durationMs: 9000, clipStartsMs: [0, 3000, 6000] });
  await new Promise((done) => setTimeout(done, 30));
  expect(ctl.ref.startVoiceover.mock.calls).toEqual([[true], [false]]);
  across.release();
  await drain();
  expect(mockAddTake.mock.calls.at(-1)?.[0].stillSegmentId).toBeUndefined();
});
