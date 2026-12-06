import { beforeEach, expect, it, jest } from '@jest/globals';

import { stillMicrophone } from './still-microphone';

const mockPermission = jest.fn(async () => ({ granted: true }));
const mockDrop = jest.fn();
const mockPrepare = jest.fn(async () => {});
const mockActive = jest.fn(async (_active: boolean) => {});
const mockCreate = jest.fn();
let mockClock = 0.025;
const mockStop = jest.fn(async () => {});
const mockUnsubscribe = jest.fn();
let mockCallChanged: ((state: { isActive: boolean }) => void) | undefined;
let mockMic: MockRecorder;

class MockRecorder {
  isRecording = false;
  get currentTime() {
    return mockClock;
  }
  uri = 'file:///still.m4a';
  prepareToRecordAsync = mockPrepare;
  stop = mockStop;
  release = jest.fn();
  record = () => {
    this.isRecording = true;
  };
  report?: (state: { isFinished: boolean; hasError?: boolean }) => void;
  addListener = (_event: string, handler: typeof this.report) => {
    this.report = handler;
  };
  constructor() {
    mockMic = this;
    mockCreate();
  }
}
jest.mock('expo-audio', () => ({
  AudioModule: {
    get AudioRecorder() {
      return MockRecorder;
    },
  },
  requestRecordingPermissionsAsync: () => mockPermission(),
  RecordingPresets: { HIGH_QUALITY: { ios: {}, android: {} } },
  setAudioModeAsync: async () => {},
  setIsAudioActiveAsync: (active: boolean) => mockActive(active),
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active' },
}));
jest.mock('../../../modules/expo-call-detector/src/CallDetectorModule', () => ({
  isCallActive: () => false,
  addListener: (_name: string, onChange: typeof mockCallChanged) => {
    mockCallChanged = onChange;
    return { remove: mockUnsubscribe };
  },
}));
jest.mock('@/utils/file-store', () => ({ deleteQuietly: (uri: string) => mockDrop(uri) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockClock = 0.025;
});

it('releases each recorder and keeps the audio route warm between takes until cancel', async () => {
  const interrupt = jest.fn();
  const mic = stillMicrophone(interrupt);
  await mic.prepare();
  await mic.start();
  const first = mockMic;
  const uri = first.uri;
  mockStop.mockImplementationOnce(async () => {
    first.uri = '';
    first.report?.({ isFinished: true });
  });
  await expect(mic.stop()).resolves.toEqual({ still: true, uri });
  expect(first.release).toHaveBeenCalledTimes(1);
  expect(mockDrop).not.toHaveBeenCalled();
  expect(interrupt).not.toHaveBeenCalled();
  await mic.start();
  expect(mockActive.mock.calls).toEqual([[true]]);
  mic.cancel();
  expect(mockActive).toHaveBeenLastCalledWith(false);
  expect(mockMic.release).toHaveBeenCalledTimes(1);
});

it('discards a recorder which was still preparing when the editor lost focus', async () => {
  const mic = stillMicrophone(jest.fn());
  let ready!: () => void;
  mockPrepare.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        ready = done;
      }),
  );
  await mic.prepare();
  const starting = mic.start();
  await new Promise<void>((done) => setImmediate(done));
  mic.cancel();
  ready();
  await expect(starting).rejects.toThrow('interrupted');
  expect(mockMic.release).toHaveBeenCalledTimes(1);
  expect(mockDrop).toHaveBeenCalledWith(mockMic.uri);
});

it('reports an unexpected native stop and cleans up the interrupted file', async () => {
  const interrupt = jest.fn();
  const mic = stillMicrophone(interrupt);
  await mic.prepare();
  await mic.start();
  mockMic.report?.({ isFinished: true });
  expect(interrupt).toHaveBeenCalledWith(expect.any(Error));
  mic.cancel();
  expect(mockDrop).toHaveBeenCalledWith(mockMic.uri);
});

it('drops the active file on a call interruption and ignores late native events', async () => {
  const mic = stillMicrophone(() => mic.cancel());
  await mic.prepare();
  await mic.start();
  mockCallChanged?.({ isActive: true });
  mockMic.report?.({ isFinished: true });
  expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
  expect(mockDrop).toHaveBeenCalledTimes(1);
  expect(mockMic.release).toHaveBeenCalledTimes(1);
});

it('warms the audio route before declaring readiness, without creating a native recorder', async () => {
  const mic = stillMicrophone(jest.fn());
  let activated!: () => void;
  mockActive.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        activated = done;
      }),
  );
  let ready = false;
  const preparing = mic.prepare().then(() => {
    ready = true;
  });
  await new Promise<void>((done) => setImmediate(done));
  expect(mockActive).toHaveBeenCalledWith(true);
  expect(ready).toBe(false);
  activated();
  await preparing;
  expect(mockCreate).not.toHaveBeenCalled();
  mic.cancel();
  expect(mockActive).toHaveBeenLastCalledWith(false);
});

it('waits for the first advancing iOS recorder timestamp before reporting live recording', async () => {
  const mic = stillMicrophone(jest.fn());
  mockClock = 0;
  await mic.prepare();
  let live = false;
  const start = mic.start().then(() => {
    live = true;
  });
  await new Promise<void>((done) => setImmediate(done));
  expect(mockMic.isRecording).toBe(true);
  expect(live).toBe(false);
  mockClock = 0.01;
  await start;
  expect(live).toBe(true);
  mic.cancel();
});
