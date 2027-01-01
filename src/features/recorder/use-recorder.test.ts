import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { CameraRef } from 'react-native-vision-camera';
import type { NewVoiceoverTake } from '@/db/voiceovers';

import { type ClipAnchor, END } from '@/core/clip-anchor';
import { undoAdditionBatch } from '@/core/undo-additions';

import { RecordingHold } from './recording-hold';
import { useRecorder } from './use-recorder';
import type { PhotoVoiceTake } from './join-photo-voice';
import { photoContents } from './photo-beat';
import type { PhotoMark } from './photo-markup-model';
import { useRecorderClose } from './use-recorder-close';
import { usePhotoNarration } from './use-photo-narration';

// Run the recorder's save flow through its public controls. Native effects are intentionally
// absent; these tests cover file ownership and insertion failures, not camera capture.
let mockSlots: unknown[] = [];
let mockSlot = 0;
let mockEffects: (() => void | (() => void))[] = [];
let mockEffectDeps: (unknown[] | undefined)[] = [];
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
function mockUseMemo<T>(factory: () => T, deps: unknown[]) {
  const index = mockSlot++;
  const slot = mockSlots[index] as { deps: unknown[]; value: T } | undefined;
  if (slot && slot.deps.every((dep, i) => Object.is(dep, deps[i]))) return slot.value;
  const value = factory();
  mockSlots[index] = { deps, value };
  return value;
}
jest.mock('react', () => ({
  useState: mockUseState,
  useRef: mockUseRef,
  useMemo: mockUseMemo,
  useEffectEvent: (handler: unknown) => handler,
  useLayoutEffect: (effect: () => void) => effect(),
  useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
    mockEffects.push(effect);
    mockEffectDeps.push(deps);
  },
}));
let mockOS = 'ios';
let mockFocused = true;
const mockRemoveBack = jest.fn();
const mockSubscribeBack = jest.fn((_event: string, _listener: () => boolean) => ({
  remove: mockRemoveBack,
}));
jest.mock('@/core/navigation/focus', () => ({ useScreenFocused: () => mockFocused }));
jest.mock('react-native', () => ({
  BackHandler: {
    addEventListener: (event: string, listener: () => boolean) =>
      mockSubscribeBack(event, listener),
  },
  Platform: {
    get OS() {
      return mockOS;
    },
  },
  AppState: {
    currentState: 'active',
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockAppState = listener;
      return { remove: () => {} };
    },
  },
}));
let mockAppState: (state: string) => void;
let mockVoiceNumber = 0;
const mockJoinPhotoVoice = jest.fn<typeof import('./join-photo-voice').joinPhotoVoice>();
jest.mock('./join-photo-voice', () => ({
  joinPhotoVoice: (takes: PhotoVoiceTake[]) => mockJoinPhotoVoice(takes),
}));
const mockRenderMarkedPhoto = jest.fn<typeof import('./photo-markup-render').renderMarkedPhoto>();
jest.mock('./photo-markup-render', () => ({
  renderMarkedPhoto: (uri: string, marks: PhotoMark[]) => mockRenderMarkedPhoto(uri, marks),
}));
const mockRecordVoice = jest.fn();
const mockStopVoice = jest.fn(async () => {});
const mockReleaseVoice = jest.fn();
const mockPrepareVoice = jest.fn(async () => {});
const mockSaveVoice = jest.fn<(input: NewVoiceoverTake) => Promise<void>>();
jest.mock('@/db/voiceovers', () => ({
  addVoiceoverTake: (input: NewVoiceoverTake) => mockSaveVoice(input),
}));
jest.mock('expo-audio', () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  AudioModule: {
    AudioRecorder: class {
      isRecording = true;
      uri = 'file:///voice-' + ++mockVoiceNumber + '.m4a';
      prepareToRecordAsync = mockPrepareVoice;
      addListener = jest.fn();
      record = mockRecordVoice;
      stop = mockStopVoice;
      release = mockReleaseVoice;
    },
  },
}));
let mockLiveClips: { id: string }[] = [];
jest.mock('drizzle-orm/expo-sqlite', () => ({ useLiveQuery: () => ({ data: mockLiveClips }) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'picker-action' }));
const mockProbe =
  jest.fn<
    (
      uri: string,
    ) => Promise<{ video?: { durationMs: number }; audio?: object; durationMs?: number }>
  >();
jest.mock('@mieweb/pulse-editor', () => ({ probe: (uri: string) => mockProbe(uri) }), {
  virtual: true,
});

const mockCapturePhoto = jest.fn<() => Promise<{ filePath: string }>>();
const mockAddMediaClips = jest.fn<typeof import('./add-media-clips').addMediaClips>();
jest.mock('./add-media-clips', () => ({
  addMediaClips: (...args: Parameters<typeof mockAddMediaClips>) => mockAddMediaClips(...args),
}));
const mockCreateRecorder = jest.fn<() => Promise<unknown>>();
jest.mock('react-native-vision-camera', () => ({
  CommonResolutions: { FHD_16_9: {} },
  VisionCamera: {
    createPhotoOutput: () => ({ capturePhotoToFile: mockCapturePhoto }),
    createVideoOutput: () => ({
      createRecorder: mockCreateRecorder,
      setOutputSettings: async () => {},
    }),
  },
}));
const mockAddSegment = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockAddSegmentCover = jest.fn<() => Promise<void>>();
const mockExpectCover = jest.fn();
const mockDeleteDraft = jest.fn<() => Promise<void>>();
const mockCreateDraft = jest.fn<(draft: unknown) => Promise<string>>();
const mockSegmentsForDraft = jest.fn<() => unknown>(() => []);
jest.mock('@/db/drafts', () => ({
  addSegment: (...args: unknown[]) => mockAddSegment(...args),
  addSegmentCover: () => mockAddSegmentCover(),
  expectSegmentCover: (...args: unknown[]) => mockExpectCover(...args),
  segmentsForDraft: () => mockSegmentsForDraft(),
  deleteDraft: () => mockDeleteDraft(),
  createDraft: (draft: unknown) => mockCreateDraft(draft),
}));
jest.mock('@/db/settings', () => ({
  getRecorderPrefs: async () => ({ facing: 'back', stabilization: 'off', muted: false }),
}));
const mockRelease = jest.fn();
const mockBeginBatch = jest.fn<(key: string) => Promise<void>>();
const mockEndBatch = jest.fn();
const mockSession = jest.fn(() => ({
  open: () => mockRelease,
  store: { beginBatch: mockBeginBatch, endBatch: mockEndBatch },
}));
const mockLinkedProject = jest.fn<() => string | undefined>();
jest.mock('@/db/editor-link', () => ({ findLinkedProject: () => mockLinkedProject() }));
const mockHasRetainedUndo = jest.fn<() => boolean>();
const mockDeleteTimelineClip = jest.fn<(draftId: string, id: string) => Promise<void>>();
jest.mock('@/features/editor/persistent-editor-history', () => ({
  deleteTimelineClip: (draftId: string, id: string) => mockDeleteTimelineClip(draftId, id),
  hasRetainedUndo: () => mockHasRetainedUndo(),
  editorUndoSession: () => mockSession(),
}));
const mockWaitForUndoHistory = jest.fn<() => Promise<void>>();
jest.mock('@/core/undo-write-barrier', () => ({
  waitForUndoHistory: () => mockWaitForUndoHistory(),
}));
const mockShowToast = jest.fn();
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
jest.mock('@/features/transcription/clip-queue', () => ({ dropClipJobs: () => {} }));
const mockPersistRecording =
  jest.fn<(uri: string, draftId: string, segmentId: string) => Promise<string>>();
const mockDeleteQuietly = jest.fn();
jest.mock('@/utils/file-store', () => ({
  absolutize: (relative: string) => `file:///documents/${relative}`,
  persistRecording: (...args: [string, string, string]) => mockPersistRecording(...args),
  deleteQuietly: (...args: unknown[]) => mockDeleteQuietly(...args),
}));
const mockDuration = jest.fn<() => Promise<number>>();
const mockCoverFailed = jest.fn();
jest.mock('@/utils/video', () => ({
  getDurationMs: () => mockDuration(),
  coverFailed: (...args: unknown[]) => mockCoverFailed(...args),
}));
jest.mock('../../../modules/expo-call-detector/src/CallDetectorModule', () => ({
  isCallActive: () => false,
}));
jest.mock('./recorder-format', () => ({ learnRecorderFormat: async () => {} }));
jest.mock('./screen-take', () => ({ useScreenTake: () => ({ phase: 'idle' }) }));
const mockImportMedia =
  jest.fn<
    (
      target: () => Promise<string>,
      anchor: () => ClipAnchor,
      callbacks: { onWriting(id: string): void },
    ) => Promise<void>
  >();
jest.mock('./use-import-media', () => ({
  useImportMedia: () => ({ importing: false, importMedia: mockImportMedia }),
}));
jest.mock('./use-call-state', () => ({
  useCallState: () => ({ callActive: false, appActive: true }),
}));

const relative = 'drafts/draft/segments/new.mp4';
const savedUri = `file:///documents/${relative}`;
const nativeUri = 'file:///camera/new.mov';
const anchor: ClipAnchor = {
  before: 'original',
  split: { sourceMs: 1500, offsetMs: 1500, sourceKey: 'original.mp4', rightId: 'right' },
};

const blank = { name: 'Project from link', context: { server: 'https://pulse.test', ref: 'room' } };
function renderRecorder(
  initial: string | null = 'draft',
  reserveForCapture = false,
  hasPendingTransfer?: (id: string) => boolean,
) {
  mockSlot = 0;
  mockEffects = [];
  mockEffectDeps = [];
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Controlled hook harness, without a native renderer.
  return useRecorder(initial ?? undefined, initial ? undefined : blank, undefined, {
    insertAnchor: anchor,
    reserveForCapture,
    hasPendingTransfer,
  });
}

/** Renders again and runs the effects whose dependencies changed, as a commit would. */
function rerender() {
  const before = mockEffectDeps;
  const recorder = renderRecorder();
  mockEffects.forEach((effect, i) => {
    const deps = mockEffectDeps[i];
    const was = before[i];
    if (!deps || !was || deps.some((dep, j) => !Object.is(dep, was[j]))) effect();
  });
  return recorder;
}

function readyRecorder() {
  const recorder = renderRecorder();
  recorder.cameraRef.current = {} as CameraRef;
  recorder.onCameraReady();
  return renderRecorder();
}

async function recordTake() {
  const recorder = readyRecorder();
  recorder.toggleRecording();
  await recorder.finalizeRecording();
  return renderRecorder();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockSlots = [];
  mockLiveClips = [];
  mockOS = 'ios';
  mockFocused = true;
  mockCreateRecorder.mockResolvedValue({
    filePath: '/camera/new.mov',
    startRecording: async (finished: (path: string) => void) => finished('/camera/new.mov'),
    stopRecording: async () => {},
  });
  mockPersistRecording.mockResolvedValue(relative);
  mockDuration.mockResolvedValue(1000);
  mockAddSegment.mockResolvedValue();
  mockAddSegmentCover.mockResolvedValue();
  mockDeleteDraft.mockResolvedValue();
  mockHasRetainedUndo.mockReturnValue(false);
  mockWaitForUndoHistory.mockResolvedValue();
});

it('reserves an explicitly chosen blank project for its first external beat and uses it for later takes', async () => {
  const creation = Promise.withResolvers<string>();
  mockCreateDraft.mockReturnValueOnce(creation.promise);
  const recorder = renderRecorder(null, true);
  mockEffects.forEach((effect) => effect());
  expect(mockCreateDraft).toHaveBeenCalledWith(blank);
  const concurrentTake = recorder.ensureDraft();
  creation.resolve('blank-project');
  await expect(concurrentTake).resolves.toBe('blank-project');
  const resumed = renderRecorder(null, true);
  expect(resumed.draftId).toBe('blank-project');
  await expect(resumed.ensureDraft()).resolves.toBe('blank-project');
  expect(mockCreateDraft).toHaveBeenCalledTimes(1);
});

it('keeps a blank recorder lazy when it was not explicitly chosen for capture', () => {
  renderRecorder(null);
  mockEffects.forEach((effect) => effect());
  expect(mockCreateDraft).not.toHaveBeenCalled();
});

it('cleans up an empty reservation if the recorder closes while the project is being created', async () => {
  const creation = Promise.withResolvers<string>();
  mockCreateDraft.mockReturnValueOnce(creation.promise);
  const recorder = renderRecorder(null, true);
  const cleanup = mockEffects.map((effect) => effect());
  const reservation = recorder.ensureDraft();
  for (const dispose of cleanup) if (typeof dispose === 'function') dispose();
  creation.resolve('abandoned-project');
  await reservation;
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  expect(mockDeleteDraft).toHaveBeenCalledTimes(1);
});

it('applies both hardware clicks when both arrive before audio focus is ready', async () => {
  const recorder = readyRecorder();
  const focus = Promise.withResolvers<boolean>();
  const prepareStart = jest.fn(() => focus.promise);
  const stop = jest.fn(async () => finish('/camera/quick.mov'));
  let finish: (path: string) => void;
  mockCreateRecorder.mockResolvedValueOnce({
    filePath: '/camera/quick.mov',
    startRecording: async (finished: (path: string) => void) => {
      finish = finished;
    },
    stopRecording: stop,
  });

  const first = recorder.toggleRecording(prepareStart);
  const second = recorder.toggleRecording(prepareStart);
  expect(prepareStart).toHaveBeenCalledTimes(2);
  expect(mockCreateRecorder).not.toHaveBeenCalled();
  focus.resolve(true);
  await Promise.all([first, second]);
  expect(recorder.recordingShownNow()).toBe(false);
  await jest.advanceTimersByTimeAsync(1000);
  expect(mockCreateRecorder).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(mockAddSegment).toHaveBeenCalledTimes(1);
});

it('drops a pending start when navigation wins and never waits for focus to stop', async () => {
  const recorder = readyRecorder();
  const focus = Promise.withResolvers<boolean>();
  const prepareStart = jest.fn(() => focus.promise);
  const start = recorder.toggleRecording(prepareStart);
  focus.resolve(false);
  await start;
  expect(mockCreateRecorder).not.toHaveBeenCalled();

  recorder.toggleRecording();
  expect(recorder.recordingShownNow()).toBe(true);
  recorder.toggleRecording(prepareStart);
  expect(recorder.recordingShownNow()).toBe(false);
  expect(prepareStart).toHaveBeenCalledTimes(1);
  await recorder.finalizeRecording();
});

it.each(['hold', 'tap'] as const)(
  'a hardware hold release only saves a take started by that hold (%s)',
  async (startedBy) => {
    const recorder = readyRecorder();
    const hold = new RecordingHold();
    const saved = Promise.withResolvers<void>();
    mockAddSegment.mockImplementationOnce(async () => saved.resolve());
    let writeFile: (path: string) => void;
    const stop = jest.fn(async () => writeFile('/camera/new.mov'));
    mockCreateRecorder.mockResolvedValueOnce({
      filePath: '/camera/new.mov',
      startRecording: async (finished: (path: string) => void) => {
        writeFile = finished;
      },
      stopRecording: stop,
    });

    if (startedBy === 'tap') recorder.toggleRecording();
    await hold.begin('hardware', null, recorder.startHoldRecording);
    await jest.advanceTimersByTimeAsync(1000);
    expect(recorder.recordingShownNow()).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    hold.end('hardware', recorder.endHoldRecording);
    if (startedBy === 'tap') {
      expect(stop).not.toHaveBeenCalled();
      expect(recorder.recordingShownNow()).toBe(true);
      recorder.toggleRecording();
    }
    await saved.promise;
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mockPersistRecording).toHaveBeenCalledTimes(1);
    expect(mockAddSegment).toHaveBeenCalledTimes(1);
  },
);

describe('leaving a recorder whose last clip was taken out', () => {
  // Run the lifecycle effects only for cleanup checks; capture the native-free latest render.
  function unmount() {
    const cleanup = mockEffects.map((effect) => effect());
    for (const dispose of cleanup) if (typeof dispose === 'function') dispose();
  }
  async function finishCleanup() {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  }

  it.each([true, false])(
    'keeps a blank draft only while its own Mac clip is pending (%s)',
    async (pending) => {
      mockCreateDraft.mockResolvedValueOnce('blank-project');
      const hasPendingTransfer = jest.fn((id: string) => pending && id === 'blank-project');
      const recorder = renderRecorder(null, false, hasPendingTransfer);
      await recorder.ensureDraft();
      renderRecorder(null, false, hasPendingTransfer);
      unmount();
      await finishCleanup();
      expect(hasPendingTransfer).toHaveBeenCalledWith('blank-project');
      expect(mockDeleteDraft).toHaveBeenCalledTimes(pending ? 0 : 1);
    },
  );

  it('waits for the editor checkpoint and retains an empty draft with Redo', async () => {
    await recordTake();
    let complete!: () => void;
    mockWaitForUndoHistory.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    mockHasRetainedUndo.mockReturnValue(true);

    unmount();
    expect(mockDeleteDraft).not.toHaveBeenCalled();
    expect(mockHasRetainedUndo).not.toHaveBeenCalled();
    complete();
    await finishCleanup();

    expect(mockHasRetainedUndo).toHaveBeenCalledTimes(1);
    expect(mockDeleteDraft).not.toHaveBeenCalled();
  });

  it('keeps a shared timeline even when its last beat was removed on another device', async () => {
    await recordTake();
    mockLinkedProject.mockReturnValueOnce('linked');
    unmount();
    await finishCleanup();
    expect(mockDeleteDraft).not.toHaveBeenCalled();
  });

  it('still removes an empty draft without retained Redo', async () => {
    await recordTake();
    unmount();
    await finishCleanup();

    expect(mockHasRetainedUndo).toHaveBeenCalledTimes(1);
    expect(mockDeleteDraft).toHaveBeenCalledTimes(1);
  });
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('recorder drag to trash', () => {
  function recorderAtMiddle() {
    mockLiveClips = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const recorder = renderRecorder();
    mockEffects.forEach((effect) => effect());
    recorder.setInsertAnchor({ before: 'b', next: 'c' });
    return recorder;
  }

  it('moves the insertion point immediately and waits for the undoable deletion', async () => {
    const write = Promise.withResolvers<void>();
    mockDeleteTimelineClip.mockReturnValueOnce(write.promise);
    const recorder = recorderAtMiddle();
    const deletion = recorder.deleteSegment('b');
    expect(mockDeleteTimelineClip).toHaveBeenCalledWith('draft', 'b');
    expect(recorder.getInsertAnchor()).toEqual({ before: 'c' });
    write.resolve();
    await expect(deletion).resolves.toBe(true);
    expect(recorder.getInsertAnchor()).toEqual({ before: 'c' });
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it('reports a failed drop to the grid and restores the previous insertion point', async () => {
    const message = 'This clip is too large to keep in Undo history.';
    mockDeleteTimelineClip.mockRejectedValueOnce(new Error(message));
    const recorder = recorderAtMiddle();
    await expect(recorder.deleteSegment('b')).resolves.toBe(false);
    expect(recorder.getInsertAnchor()).toEqual({ before: 'b', next: 'c' });
    expect(mockShowToast).toHaveBeenCalledWith({
      kind: 'error',
      title: 'Couldn’t delete the clip',
      message,
    });
  });

  it('keeps a newer cursor choice even after moving back to the end during a failed save', async () => {
    const write = Promise.withResolvers<void>();
    mockDeleteTimelineClip.mockReturnValueOnce(write.promise);
    const recorder = recorderAtMiddle();
    recorder.setInsertAnchor({ before: 'c' });
    const deletion = recorder.deleteSegment('c');
    expect(recorder.getInsertAnchor()).toEqual(END);
    recorder.setInsertAnchor({ before: 'a', next: 'b' });
    recorder.setInsertAnchor(END);
    write.reject(new Error('Could not save.'));
    await expect(deletion).resolves.toBe(false);
    expect(recorder.getInsertAnchor()).toEqual(END);
  });
});

describe('recorder media selection history', () => {
  it('opens no Undo batch for a picker canceled before it produces media', async () => {
    mockImportMedia.mockResolvedValueOnce();
    renderRecorder().importMedia();
    await mockImportMedia.mock.results[0].value;
    expect(mockSession).not.toHaveBeenCalled();
  });

  it('ignores a second add while the first picker or import is still running', async () => {
    const first = Promise.withResolvers<void>();
    mockImportMedia.mockReturnValueOnce(first.promise);
    const recorder = renderRecorder();
    recorder.importMedia();
    recorder.importMedia();
    expect(mockImportMedia).toHaveBeenCalledTimes(1);
    first.resolve();
    await first.promise;
    mockImportMedia.mockResolvedValueOnce();
    recorder.importMedia();
    expect(mockImportMedia).toHaveBeenCalledTimes(2);
  });

  it('gives committed clips one step and closes its batch after a partial import', async () => {
    mockBeginBatch.mockResolvedValueOnce();
    mockImportMedia.mockImplementationOnce(async (target, _anchor, { onWriting }) => {
      expect(await target()).toBe('draft');
      onWriting('first');
      onWriting('second');
      expect(undoAdditionBatch('draft', ['first', 'second'])).toBe('picker-action');
      // The real converter can stop here with the first clip committed.
    });
    renderRecorder().importMedia();
    await mockImportMedia.mock.results[0].value;
    expect(mockBeginBatch).toHaveBeenCalledWith('picker-action');
    expect(mockEndBatch).toHaveBeenCalledWith('picker-action');
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(undoAdditionBatch('draft', ['first'])).toBeUndefined();
  });
});

describe('saving a camera take at the insertion point', () => {
  it('reports a stale split target and removes only the uncommitted saved recording', async () => {
    const message = 'The clip at the insertion point changed. Choose the position again.';
    mockAddSegment.mockRejectedValueOnce(new Error(message));

    const recorder = await recordTake();

    const getAnchor = mockAddSegment.mock.calls[0][2] as () => ClipAnchor;
    expect(getAnchor()).toEqual(anchor);
    expect(mockShowToast).toHaveBeenCalledWith({
      kind: 'error',
      title: 'Couldn’t save the recording',
      message,
    });
    expect(mockDeleteQuietly.mock.calls).toEqual([[savedUri]]);
    expect(mockCoverFailed).toHaveBeenCalledWith(savedUri);
    expect(mockAddSegmentCover).not.toHaveBeenCalled();
    expect(recorder.isRecording).toBe(false);
  });

  it('leaves camera-owned media alone when moving it into the draft fails', async () => {
    mockPersistRecording.mockRejectedValueOnce(new Error('No space left'));

    await recordTake();

    expect(mockPersistRecording).toHaveBeenCalledWith(nativeUri, 'draft', expect.any(String));
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    expect(mockCoverFailed).not.toHaveBeenCalled();
    expect(mockAddSegment).not.toHaveBeenCalled();
    expect(mockShowToast).toHaveBeenCalled();
  });

  it('retains a successfully inserted recording and starts its cover', async () => {
    await recordTake();

    expect(mockAddSegment).toHaveBeenCalledTimes(1);
    expect(mockExpectCover).toHaveBeenCalledWith(relative);
    expect(mockAddSegmentCover).toHaveBeenCalledTimes(1);
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    expect(mockCoverFailed).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();
  });
});

describe('the camera output after a failed take (#314)', () => {
  const failure = new Error('The audio encoder failed');
  type Start = (finished: (path: string) => void, failed: (e: unknown) => void) => Promise<void>;
  const recorderWith = (startRecording: Start) => ({
    filePath: '/camera/new.mov',
    startRecording,
    stopRecording: async () => {},
  });
  const reportsError = () => recorderWith(async (_finished, failed) => failed(failure));
  const rejectsStart = () =>
    recorderWith(async () => {
      throw failure;
    });
  // Starts, then never answers the stop.
  const stopsAnswering = () => recorderWith(async () => {});

  // Stops the take and waits for its save, past the stop's stall check.
  async function finish(recorder: ReturnType<typeof renderRecorder>) {
    const saved = recorder.finalizeRecording();
    await jest.advanceTimersByTimeAsync(10_000);
    await saved;
  }

  async function take(native?: ReturnType<typeof recorderWith>) {
    const recorder = readyRecorder();
    if (native) mockCreateRecorder.mockResolvedValueOnce(native);
    recorder.toggleRecording();
    await finish(recorder);
    return { before: recorder, after: rerender() };
  }

  async function expectNextTakeOn(recorder: ReturnType<typeof renderRecorder>) {
    const calls = mockCreateRecorder.mock.calls.length;
    recorder.toggleRecording();
    await finish(recorder);
    expect(mockCreateRecorder).toHaveBeenCalledTimes(calls + 1);
    expect(mockCreateRecorder.mock.contexts[calls]).toBe(recorder.videoOutput);
  }

  beforeEach(() => {
    mockOS = 'android';
    mockProbe.mockResolvedValue({});
  });

  it.each([
    ['reported an error', reportsError],
    ['rejected the start', rejectsStart],
    ['stopped answering', stopsAnswering],
  ])('replaces it on Android when the recorder %s', async (_case, native) => {
    const { before, after } = await take(native());

    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Couldn’t save the recording' }),
    );
    expect(after.videoOutput).not.toBe(before.videoOutput);
    await expectNextTakeOn(after);
  });

  it('replaces it on Android when the failed take is kept', async () => {
    mockProbe.mockResolvedValue({ video: { durationMs: 900 } });

    const { before, after } = await take(reportsError());

    expect(mockAddSegment).toHaveBeenCalledTimes(1);
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(after.videoOutput).not.toBe(before.videoOutput);
    await expectNextTakeOn(after);
  });

  it.each(['a take saves', 'only saving the take fails', 'the recorder fails on iOS'])(
    'keeps it when %s',
    async (when) => {
      if (when === 'only saving the take fails') {
        mockPersistRecording.mockRejectedValueOnce(new Error('No space'));
      }
      if (when === 'the recorder fails on iOS') mockOS = 'ios';

      const { before, after } = await take(mockOS === 'ios' ? reportsError() : undefined);

      expect(after.videoOutput).toBe(before.videoOutput);
      await expectNextTakeOn(after);
    },
  );

  it.each(['tap', 'hold'] as const)(
    'starts a %s from a render before the replacement on the new output',
    async (control) => {
      const { before } = await take(reportsError());
      // The screen's control from before the save ended, as after waiting for audio focus.
      if (control === 'tap') before.toggleRecording();
      else before.startHoldRecording();

      expect(mockCreateRecorder).toHaveBeenCalledTimes(1);
      expect(before.recordingShownNow()).toBe(true);
      const after = rerender();
      await finish(after);
      expect(after.videoOutput).not.toBe(before.videoOutput);
      expect(mockCreateRecorder).toHaveBeenCalledTimes(2);
      expect(mockCreateRecorder.mock.contexts[1]).toBe(after.videoOutput);
    },
  );
});

describe('capturing stills', () => {
  beforeEach(() => {
    mockAddMediaClips.mockImplementation(async ([item], draft, { onAdded }) => {
      const draftId = typeof draft === 'string' ? draft : await draft();
      const id = item.uri.split('/').pop()!;
      onAdded?.(id);
      return { draftId, added: [id], skipped: [], cancelled: false };
    });
  });

  function mountClose(recorder: ReturnType<typeof useRecorder>, handleAndroidBack = true) {
    const onClose = jest.fn();
    const start = mockEffects.length;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Use the recorder hook harness above.
    const close = useRecorderClose({
      openingRef: { current: false },
      finalizeRecording: recorder.finalizeRecording,
      getDraftId: recorder.getDraftId,
      handleAndroidBack,
      onClose,
    });
    const cleanup = mockEffects.slice(start).map((effect) => effect());
    return { onClose, close, unmount: () => cleanup.forEach((remove) => remove?.()) };
  }

  it('consumes Android Back through photo review, a failed save, and a successful retry', async () => {
    mockOS = 'android';
    const recorder = readyRecorder();
    const takeSnapshot = jest.fn(async () => ({
      saveToTemporaryFileAsync: async () => '/review.jpg',
      dispose: jest.fn(),
    }));
    recorder.cameraRef.current = { takeSnapshot } as unknown as CameraRef;
    const { onClose, close, unmount } = mountClose(recorder);
    expect(mockSubscribeBack).toHaveBeenCalledWith('hardwareBackPress', expect.any(Function));
    const back = mockSubscribeBack.mock.calls[0][1];
    const exposure = recorder.reviewStill();
    expect(back()).toBe(true);
    await exposure;
    await jest.advanceTimersByTimeAsync(0);
    expect(onClose).not.toHaveBeenCalled();
    expect(back()).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(onClose).not.toHaveBeenCalled();

    const conversion = Promise.withResolvers<Awaited<ReturnType<typeof mockAddMediaClips>>>();
    mockAddMediaClips.mockReturnValueOnce(conversion.promise);
    const saving = renderRecorder().savePhoto();
    expect(back()).toBe(true);
    expect(back()).toBe(true);
    await close();
    expect(onClose).not.toHaveBeenCalled();
    conversion.reject(new Error('Disk full'));
    await saving;
    await jest.advanceTimersByTimeAsync(0);
    expect(back()).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(onClose).not.toHaveBeenCalled();
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    expect(renderRecorder().stillPreview).toBe('file:///review.jpg');

    const review = renderRecorder();
    mockSegmentsForDraft.mockReturnValueOnce({
      limit: () => ({ get: () => ({ id: 'review.jpg' }) }),
    });
    const retry = review.savePhoto();
    expect(back()).toBe(true);
    expect(back()).toBe(true);
    await retry;
    await jest.advanceTimersByTimeAsync(0);
    expect(takeSnapshot).toHaveBeenCalledTimes(1);
    expect(mockDeleteQuietly.mock.calls).toEqual([['file:///review.jpg']]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith({ draftId: 'draft', hasClips: true });
    unmount();
    expect(mockRemoveBack).toHaveBeenCalledTimes(1);
  });

  it('leaves Back to the covering screen or the PulseKit shell', () => {
    const recorder = readyRecorder();
    mountClose(recorder, false);
    mockFocused = false;
    mountClose(recorder);
    expect(mockSubscribeBack).not.toHaveBeenCalled();
  });

  it('keeps a review undecided if the host exits during exposure', async () => {
    const recorder = readyRecorder();
    const exposure = Promise.withResolvers<{ filePath: string }>();
    mockCapturePhoto.mockReturnValueOnce(exposure.promise);
    const reviewing = recorder.reviewStill();
    const exiting = recorder.finalizeRecording();
    exposure.resolve({ filePath: '/first.jpg' });
    await reviewing;
    await expect(exiting).resolves.toBe(false);
    expect(mockAddMediaClips).not.toHaveBeenCalled();
    expect(renderRecorder().stillPreview).toBe('file:///first.jpg');
  });

  it('converts the marked copy at the original anchor, retaining the raw source on failure', async () => {
    const recorder = readyRecorder();
    mockCapturePhoto.mockResolvedValueOnce({ filePath: '/raw.jpg' });
    await recorder.reviewStill();
    recorder.setInsertAnchor({ before: 'later' });
    const render = jest.fn(async () => 'file:///marked.jpg');
    mockAddMediaClips.mockRejectedValueOnce(new Error('Disk full'));
    const accept = () => renderRecorder().saveReviewedPhoto('file:///raw.jpg', render);
    await expect(accept()).resolves.toBeNull();
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual(['file:///marked.jpg']);
    expect(renderRecorder().stillPreview).toBe('file:///raw.jpg');
    await expect(accept()).resolves.toMatchObject({ clipId: 'marked.jpg' });
    const [items, , opts] = mockAddMediaClips.mock.calls[1];
    expect(items).toEqual([{ type: 'image', uri: 'file:///marked.jpg' }]);
    expect(opts.anchor?.()).toEqual(anchor);
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual([
      'file:///marked.jpg',
      'file:///raw.jpg',
      'file:///marked.jpg',
    ]);
    await expect(accept()).resolves.toBeNull();
    expect(render).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    'takes the next picture while the first converts (success: %s)',
    async (success) => {
      const recorder = readyRecorder();
      mockCapturePhoto
        .mockResolvedValueOnce({ filePath: '/first.jpg' })
        .mockResolvedValueOnce({ filePath: '/next.jpg' });
      const conversion = Promise.withResolvers<Awaited<ReturnType<typeof mockAddMediaClips>>>();
      mockAddMediaClips.mockReturnValueOnce(conversion.promise);
      await recorder.reviewStill();
      const first = { image: 'file:///first.jpg' };
      const saving = renderRecorder().saveReviewedPhoto(first.image);
      const second = renderRecorder().reviewNextStill(first.image);
      void renderRecorder().reviewNextStill(first.image);
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCapturePhoto).toHaveBeenCalledTimes(2);
      expect(renderRecorder().nextPreview).toBe('file:///next.jpg');
      if (success)
        conversion.resolve({ draftId: 'draft', added: ['first'], skipped: [], cancelled: false });
      else conversion.reject(new Error('Disk full'));
      await Promise.all([saving, second]);
      if (!success) {
        expect(renderRecorder().stillPreview).toBe('file:///first.jpg');
        expect(mockDeleteQuietly).not.toHaveBeenCalled();
        await renderRecorder().saveReviewedPhoto(first.image);
      }
      expect(renderRecorder().stillPreview).toBe('file:///next.jpg');
      expect(mockDeleteQuietly.mock.calls.flat()).toEqual(['file:///first.jpg']);
      await expect(recorder.finalizeRecording()).resolves.toBe(false);
      await expect(renderRecorder().savePhoto()).resolves.toEqual({
        draftId: 'draft',
        clipId: 'next.jpg',
      });
      expect(mockCapturePhoto).toHaveBeenCalledTimes(2);
    },
  );

  it('can retake an early next shot and releases a late exposure on unmount', async () => {
    const recorder = readyRecorder();
    const cleanup = mockEffects.map((effect) => effect());
    const late = Promise.withResolvers<{ filePath: string }>();
    mockCapturePhoto
      .mockResolvedValueOnce({ filePath: '/first.jpg' })
      .mockResolvedValueOnce({ filePath: '/bad.jpg' })
      .mockReturnValueOnce(late.promise);
    const conversion = Promise.withResolvers<Awaited<ReturnType<typeof mockAddMediaClips>>>();
    mockAddMediaClips.mockReturnValueOnce(conversion.promise);
    await recorder.reviewStill();
    const saving = renderRecorder().saveReviewedPhoto('file:///first.jpg');
    await jest.advanceTimersByTimeAsync(0);
    void renderRecorder().reviewNextStill('file:///first.jpg');
    await jest.advanceTimersByTimeAsync(0);
    renderRecorder().discardNextStill('file:///bad.jpg');
    expect(renderRecorder().nextPreview).toBeNull();
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual(['file:///bad.jpg']);
    const next = renderRecorder().reviewNextStill('file:///first.jpg');
    for (const dispose of cleanup) dispose?.();
    conversion.resolve({ draftId: 'draft', added: ['first'], skipped: [], cancelled: false });
    await saving;
    late.resolve({ filePath: '/late.jpg' });
    await next;
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual([
      'file:///bad.jpg',
      'file:///first.jpg',
      'file:///late.jpg',
    ]);
  });

  it('reviews just one exposure, with no draft write or history entry on Retake', async () => {
    const recorder = readyRecorder();
    mockCapturePhoto.mockResolvedValueOnce({ filePath: '/review.jpg' });
    await Promise.all([recorder.reviewStill(), recorder.reviewStill(), recorder.savePhoto()]);
    expect(mockCapturePhoto).toHaveBeenCalledTimes(1);
    expect(renderRecorder().stillPreview).toBe('file:///review.jpg');
    await expect(recorder.finalizeRecording()).resolves.toBe(false);
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    recorder.importMedia();
    recorder.toggleRecording();
    expect(mockImportMedia).not.toHaveBeenCalled();
    expect(mockCreateRecorder).not.toHaveBeenCalled();
    recorder.discardStill();
    expect(renderRecorder().stillPreview).toBeNull();
    await expect(recorder.finalizeRecording()).resolves.toBe(true);
    expect(mockAddMediaClips).not.toHaveBeenCalled();
    expect(mockCreateDraft).not.toHaveBeenCalled();
    expect(mockDeleteQuietly.mock.calls).toEqual([['file:///review.jpg']]);
  });

  it('commits the reviewed photo once at the insertion point from exposure', async () => {
    const recorder = readyRecorder();
    mockCapturePhoto.mockResolvedValueOnce({ filePath: '/keep.jpg' });
    await recorder.reviewStill();
    recorder.setInsertAnchor({ before: 'later' });
    const accept = renderRecorder().savePhoto();
    recorder.discardStill();
    await expect(renderRecorder().savePhoto()).resolves.toBeNull();
    await expect(accept).resolves.toEqual({ draftId: 'draft', clipId: 'keep.jpg' });
    expect(mockAddMediaClips).toHaveBeenCalledTimes(1);
    const [items, , options] = mockAddMediaClips.mock.calls[0];
    expect(items).toEqual([{ type: 'image', uri: 'file:///keep.jpg' }]);
    expect(options.anchor?.()).toEqual(anchor);
    expect(mockDeleteQuietly.mock.calls).toEqual([['file:///keep.jpg']]);
    expect(renderRecorder().stillPreview).toBeNull();
    expect(renderRecorder().savingStills).toBe(false);
  });

  it('retries a failed save without exposing again or deleting its input', async () => {
    const recorder = readyRecorder();
    mockCapturePhoto
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce({ filePath: '/retry.jpg' });
    await recorder.reviewStill();
    expect(renderRecorder().savingStills).toBe(false);
    await recorder.reviewStill();
    mockAddMediaClips.mockRejectedValueOnce(new Error('Disk full'));
    const failed = renderRecorder().savePhoto();
    await expect(recorder.finalizeRecording()).resolves.toBe(false);
    await expect(failed).resolves.toBeNull();
    expect(recorder.hasPendingStill()).toBe(true);
    await expect(recorder.finalizeRecording()).resolves.toBe(false);
    expect(mockShowToast).toHaveBeenCalledTimes(2);
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    expect(renderRecorder().stillPreview).toBe('file:///retry.jpg');
    await expect(renderRecorder().savePhoto()).resolves.toEqual({
      draftId: 'draft',
      clipId: 'retry.jpg',
    });
    await expect(recorder.finalizeRecording()).resolves.toBe(true);
    expect(mockCapturePhoto).toHaveBeenCalledTimes(2);
    expect(mockDeleteQuietly.mock.calls).toEqual([['file:///retry.jpg']]);
  });

  it.each(['before', 'after'])(
    'cleans up a review when unmounted %s exposure finishes',
    async (when) => {
      const recorder = readyRecorder();
      const cleanup = mockEffects.map((effect) => effect());
      const exposure = Promise.withResolvers<{ filePath: string }>();
      mockCapturePhoto.mockReturnValueOnce(exposure.promise);
      const review = recorder.reviewStill();
      exposure.resolve({ filePath: '/temp.jpg' });
      if (when === 'after') await review;
      for (const dispose of cleanup) if (typeof dispose === 'function') dispose();
      await review;
      expect(mockDeleteQuietly.mock.calls).toEqual([['file:///temp.jpg']]);
      expect(mockAddMediaClips).not.toHaveBeenCalled();
    },
  );

  it('waits for an accepted photo on close and keeps its source through conversion', async () => {
    const recorder = readyRecorder();
    mockCapturePhoto.mockResolvedValueOnce({ filePath: '/wait.jpg' });
    await recorder.reviewStill();
    const conversion = Promise.withResolvers<Awaited<ReturnType<typeof mockAddMediaClips>>>();
    mockAddMediaClips.mockReturnValueOnce(conversion.promise);
    const save = renderRecorder().savePhoto();
    const closed = jest.fn();
    const closing = recorder.finalizeRecording().then(closed);
    await Promise.resolve();
    expect(closed).not.toHaveBeenCalled();
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    conversion.resolve({ draftId: 'draft', added: ['saved'], skipped: [], cancelled: false });
    await closing;
    expect(closed).toHaveBeenCalledWith(true);
    await expect(save).resolves.toEqual({ draftId: 'draft', clipId: 'saved' });
    expect(recorder.hasPendingStill()).toBe(false);
    expect(mockDeleteQuietly.mock.calls).toEqual([['file:///wait.jpg']]);
  });

  it('exposes each frame at its tap and saves in order even when the last native file arrives first', async () => {
    const recorder = readyRecorder();
    const first = Promise.withResolvers<{ filePath: string }>();
    mockCapturePhoto
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ filePath: '/two.jpg' })
      .mockResolvedValueOnce({ filePath: '/three.jpg' });
    const shots = [recorder.savePhoto(), recorder.savePhoto(), recorder.savePhoto()];
    expect(mockCapturePhoto).toHaveBeenCalledTimes(3);
    expect(renderRecorder().savingStills).toBe(true);
    const close = recorder.finalizeRecording();
    recorder.toggleRecording();
    expect(mockCreateRecorder).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(mockAddMediaClips).not.toHaveBeenCalled();
    first.resolve({ filePath: '/one.jpg' });
    await close;
    expect((await Promise.all(shots)).map((s) => s?.clipId)).toEqual([
      'one.jpg',
      'two.jpg',
      'three.jpg',
    ]);
    expect(mockAddMediaClips.mock.calls.map(([[item]]) => item.uri)).toEqual([
      'file:///one.jpg',
      'file:///two.jpg',
      'file:///three.jpg',
    ]);
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual([
      'file:///one.jpg',
      'file:///two.jpg',
      'file:///three.jpg',
    ]);
    expect(renderRecorder().savingStills).toBe(false);
  });

  it('saves a subsequent still after a native capture or disk write fails', async () => {
    const recorder = readyRecorder();
    mockCapturePhoto
      .mockRejectedValueOnce(new Error('Camera unavailable'))
      .mockResolvedValueOnce({ filePath: '/two.jpg' })
      .mockResolvedValueOnce({ filePath: '/three.jpg' });
    mockAddMediaClips.mockRejectedValueOnce(new Error('Write failed'));
    const saved = await Promise.all([
      recorder.savePhoto(),
      recorder.savePhoto(),
      recorder.savePhoto(),
    ]);
    expect(saved).toEqual([null, null, { draftId: 'draft', clipId: 'three.jpg' }]);
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual(['file:///two.jpg', 'file:///three.jpg']);
    expect(mockShowToast).toHaveBeenCalledTimes(2);
  });

  it('captures the Android preview without rebinding the video session and releases its bitmap', async () => {
    mockOS = 'android';
    const recorder = readyRecorder();
    const dispose = jest.fn();
    const save = jest.fn(async () => '/android.jpg');
    recorder.cameraRef.current = {
      takeSnapshot: async () => ({ saveToTemporaryFileAsync: save, dispose }),
    } as unknown as CameraRef;
    expect(recorder.photoOutput).toBeNull();
    await expect(recorder.savePhoto()).resolves.toEqual({
      draftId: 'draft',
      clipId: 'android.jpg',
    });
    expect(save).toHaveBeenCalledWith('jpg', 90);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe('push-to-talk photo beats', () => {
  const saved = { draftId: 'draft', clipId: 'photo' };
  const shot = 'file:///raw.jpg';
  const acquireFocus = jest.fn(async () => {});
  const discardStill = jest.fn();
  const saveReviewedPhoto = jest.fn<ReturnType<typeof useRecorder>['saveReviewedPhoto']>();
  const mark: PhotoMark = { tool: 'text', at: { x: 0.5, y: 0.5 }, color: '#FFFFFF', text: 'Here' };
  const picture = [
    { id: 'before', durationMs: 4500, originalFilename: 'before.mp4' },
    { id: 'photo', durationMs: 3000, originalFilename: 'still.mp4', stillImage: 'photo.jpg' },
    { id: 'after', durationMs: 2000, originalFilename: 'after.mp4' },
  ];
  const audio = (n: number) => 'file:///voice-' + n + '.m4a';
  let image: string | null;
  function render(available = true) {
    mockSlot = 0;
    mockEffects = [];
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Same controlled hook harness as above.
    return usePhotoNarration({ image, acquireFocus, available, discardStill, saveReviewedPhoto });
  }
  function contents() {
    return photoContents(render().voice!.history);
  }
  const voices = () => contents().thoughts.map((thought) => thought.uri);
  async function thought(input: 'hold' | 'tap' = 'hold') {
    render().press(input);
    await jest.advanceTimersByTimeAsync(0);
    expect(render().voice?.phase).toBe('recording');
    await render().release(input);
    expect(render().voice?.phase).toBe('ready');
  }
  beforeEach(() => {
    mockVoiceNumber = 0;
    image = shot;
    mockSegmentsForDraft.mockReturnValue({ all: () => picture });
    mockProbe.mockResolvedValue({ durationMs: 1200, audio: {} });
    mockSaveVoice.mockResolvedValue();
    mockRenderMarkedPhoto.mockResolvedValue('file:///marked.jpg');
    saveReviewedPhoto.mockImplementation(async (_, renderImage) => {
      await renderImage?.();
      image = null;
      return saved;
    });
    mockJoinPhotoVoice.mockImplementation(async (takes) =>
      takes.length === 1
        ? takes[0]
        : { uri: 'file:///combined.wav', durationMs: takes.length * 1200 },
    );
    render();
    mockEffects.forEach((effect) => effect());
  });

  it('waits for a press, pauses between thoughts, and attaches just the speech to the exact photo', async () => {
    expect(mockPrepareVoice).not.toHaveBeenCalled();
    expect(render().voice?.phase).toBe('ready');
    await thought();
    await jest.advanceTimersByTimeAsync(30000);
    await thought('tap');
    expect(mockRecordVoice).toHaveBeenCalledTimes(2);
    expect(mockReleaseVoice).toHaveBeenCalledTimes(2);
    expect(mockSaveVoice).not.toHaveBeenCalled();
    expect(saveReviewedPhoto).not.toHaveBeenCalled();
    const finish = render().done();
    const duplicate = render().done();
    const close = render().finalize();
    expect(render().voice?.phase).toBe('saving');
    await expect(Promise.all([finish, duplicate, close])).resolves.toEqual([true, true, true]);
    expect(saveReviewedPhoto).toHaveBeenCalledTimes(1);
    expect(mockJoinPhotoVoice.mock.calls[0][0].map((t) => t.uri)).toEqual([audio(1), audio(2)]);
    expect(mockSaveVoice).toHaveBeenCalledTimes(1);
    expect(mockSaveVoice.mock.calls[0][0]).toMatchObject({
      draftId: 'draft',
      stillSegmentId: 'photo',
      startMs: 4500,
      recordStartMs: 4500,
      durationMs: 2400,
      cacheUri: 'file:///combined.wav',
      pictureSignature: expect.any(String),
    });
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual([audio(1), audio(2)]);
    expect(render().voice).toBeNull();
    image = 'file:///next.jpg';
    render();
    render().undo();
    render().redo();
    expect(contents()).toEqual({ thoughts: [], marks: [] });
  });

  it('replaces only the last thought, keeps later drawings, and undoes or redoes one edit at a time', async () => {
    await thought();
    await thought();
    render().draw();
    render().addMark(mark);
    render().endDrawing(false);
    render().retry();
    expect(render().voice?.replacing).toBe(true);
    expect(voices()).toEqual([audio(1), audio(2)]);
    await thought();
    expect(voices()).toEqual([audio(1), audio(3)]);
    expect(contents().marks).toEqual([mark]);
    render().undo();
    expect(voices()).toEqual([audio(1), audio(2)]);
    render().undo();
    expect(contents().marks).toEqual([]);
    render().redo();
    render().redo();
    expect(voices()).toEqual([audio(1), audio(3)]);
    await render().done();
    expect(mockRenderMarkedPhoto).toHaveBeenCalledWith(shot, [mark]);
    expect(mockJoinPhotoVoice.mock.calls[0][0].map((t) => t.uri)).toEqual([audio(1), audio(3)]);
    expect(mockDeleteQuietly).toHaveBeenCalledWith(audio(2));
  });

  it('limits drawing history to the open overlay and restores the previous branch on Cancel', async () => {
    await thought();
    await thought();
    render().undo();
    render().draw();
    render().redo();
    render().undo();
    expect(voices()).toEqual([audio(1)]);
    render().addMark(mark);
    render().undo();
    expect(contents().marks).toEqual([]);
    render().redo();
    expect(contents().marks).toEqual([mark]);
    render().endDrawing(true);
    render().redo();
    expect(voices()).toEqual([audio(1), audio(2)]);
    expect(contents().marks).toEqual([]);
    render().undo();
    await thought();
    render().redo();
    expect(voices()).toEqual([audio(1), audio(3)]);
    expect(render().voice?.history.edits).toHaveLength(2);
  });

  it('allows a marked photo without audio and confirms a destructive retake', async () => {
    render().draw();
    render().addMark(mark);
    render().endDrawing(false);
    render().retake();
    expect(render().voice?.confirmRetake).toBe(true);
    expect(discardStill).not.toHaveBeenCalled();
    render().cancelRetake();
    await render().done();
    expect(mockRenderMarkedPhoto).toHaveBeenCalledWith(shot, [mark]);
    expect(mockSaveVoice).not.toHaveBeenCalled();
    expect(mockJoinPhotoVoice).not.toHaveBeenCalled();
  });

  it('does not start after an early release or let an old touch release end a tap recording', async () => {
    const original = Promise.withResolvers<void>();
    acquireFocus.mockReturnValueOnce(original.promise);
    render().press('hold');
    await render().release('hold');
    render().press('tap');
    await jest.advanceTimersByTimeAsync(0);
    original.resolve();
    await render().release('hold');
    expect(mockPrepareVoice).toHaveBeenCalledTimes(1);
    expect(mockRecordVoice).toHaveBeenCalledTimes(1);
    expect(render().voice?.phase).toBe('recording');
    await render().release('tap');
    expect(voices()).toEqual([audio(1)]);
  });

  it('keeps earlier thoughts on interruption, failed replacement, and discarding a live attempt', async () => {
    await thought();
    render().retry();
    render().press('hold');
    await jest.advanceTimersByTimeAsync(0);
    mockAppState('inactive');
    mockAppState('active');
    await render().release('hold');
    expect(render().voice?.phase).toBe('ready');
    expect(voices()).toEqual([audio(1)]);
    mockProbe.mockResolvedValueOnce({ durationMs: 0 });
    await thought();
    expect(voices()).toEqual([audio(1)]);
    render().press('tap');
    await jest.advanceTimersByTimeAsync(0);
    render().retry();
    expect(voices()).toEqual([audio(1)]);
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual([audio(2), audio(3), audio(4)]);
    await thought();
    expect(voices()).toEqual([audio(5)]);
  });

  it('preserves original files across photo and voice failures and retries only missing work', async () => {
    await thought();
    await thought();
    saveReviewedPhoto.mockResolvedValueOnce(null);
    await expect(render().done()).resolves.toBe(false);
    expect(render().voice?.phase).toBe('failed');
    expect(mockDeleteQuietly).not.toHaveBeenCalled();
    mockSaveVoice.mockRejectedValueOnce(new Error('Disk full'));
    await expect(render().done()).resolves.toBe(false);
    expect(render().voice).toMatchObject({ phase: 'failed', saved, error: 'Disk full' });
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual(['file:///combined.wav']);
    await expect(render().finalize()).resolves.toBe(false);
    await expect(render(false).done()).resolves.toBe(true);
    expect(saveReviewedPhoto).toHaveBeenCalledTimes(2);
    expect(mockRecordVoice).toHaveBeenCalledTimes(2);
    expect(mockSaveVoice.mock.calls[1]).toEqual(mockSaveVoice.mock.calls[0]);
    expect(mockDeleteQuietly.mock.calls.flat()).toEqual([
      'file:///combined.wav',
      audio(1),
      audio(2),
    ]);
  });

  it('ends an active thought on external exit and holds this beat until a decision', async () => {
    render().press('tap');
    await jest.advanceTimersByTimeAsync(0);
    await expect(render().finalize()).resolves.toBe(false);
    expect(voices()).toEqual([audio(1)]);
    expect(mockSaveVoice).not.toHaveBeenCalled();
    render().retake();
    render().retake();
    expect(discardStill).toHaveBeenCalledTimes(1);
    expect(mockDeleteQuietly).toHaveBeenCalledWith(audio(1));
  });

  it('keeps the next shot separate when it arrives during the previous audio write', async () => {
    await thought();
    const pending = Promise.withResolvers<void>();
    mockSaveVoice.mockReturnValueOnce(pending.promise);
    const saving = render().done();
    await jest.advanceTimersByTimeAsync(0);
    image = 'file:///next.jpg';
    expect(render().voice?.image).toBe(shot);
    pending.resolve();
    await saving;
    render();
    expect(render().voice?.image).toBe(image);
    expect(voices()).toEqual([]);
    expect(render().voice?.history.edits).toHaveLength(0);
  });
});
