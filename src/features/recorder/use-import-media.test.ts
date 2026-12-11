import { beforeEach, expect, it, jest } from '@jest/globals';
import type { ImagePickerAsset, launchImageLibraryAsync } from 'expo-image-picker';

import { END } from '@/core/clip-anchor';
import type { addMediaClips } from './add-media-clips';
import { useImportMedia } from './use-import-media';

const mockPick = jest.fn<typeof launchImageLibraryAsync>();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (...args: Parameters<typeof launchImageLibraryAsync>) =>
    mockPick(...args),
  UIImagePickerPreferredAssetRepresentationMode: { Current: 'current' },
}));
const mockAdd = jest.fn<typeof addMediaClips>();
jest.mock('./add-media-clips', () => ({
  addMediaClips: (...args: Parameters<typeof addMediaClips>) => mockAdd(...args),
}));
const mockPermission = jest.fn<() => Promise<boolean>>();
jest.mock('./photos-access', () => ({ usePhotosAccess: () => mockPermission }));
const mockDelete = jest.fn();
jest.mock('@/utils/file-store', () => ({ deleteQuietly: (uri: string) => mockDelete(uri) }));
const mockToast = jest.fn();
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockToast }),
}));
jest.mock('./import-log', () => ({ importLog: { info: () => {}, warn: () => {} } }));
const mockAlert = jest.fn();
let mockAppStateChange: (state: string) => void;
const mockRemove = jest.fn();
let mockAppState = 'active';
const mockSetProgress = jest.fn();
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    get currentState() {
      return mockAppState;
    },
    addEventListener: (_event: string, listener: typeof mockAppStateChange) => {
      mockAppStateChange = listener;
      return { remove: mockRemove };
    },
  },
  Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
}));
let mockUnmount: () => void;
jest.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => () => void) => {
    mockUnmount = effect();
  },
  useState: () => [null, mockSetProgress],
}));

function picker() {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Exercise one hook instance with controlled native events.
  return useImportMedia().importMedia;
}
const anchor = () => END;
const mixed: ImagePickerAsset[] = [
  { uri: 'z.mov', width: 640, height: 480, type: 'video' },
  { uri: 'a.heic', width: 640, height: 480, mimeType: 'image/heic' },
  { uri: 'b.mp4', width: 640, height: 480, mimeType: 'video/mp4' },
];
beforeEach(() => {
  jest.clearAllMocks();
  mockAppState = 'active';
  mockPermission.mockResolvedValue(true);
  mockPick.mockResolvedValue({ canceled: false, assets: mixed });
  mockAdd.mockResolvedValue({
    draftId: 'd',
    added: ['z', 'a', 'b'],
    skipped: [],
    cancelled: false,
  });
});

it('opens one ordered picker and hands off every item in the selection order', async () => {
  const run = picker();
  await Promise.all([run('d', anchor), run('d', anchor)]);
  expect(mockPick).toHaveBeenCalledTimes(1);
  expect(mockPick).toHaveBeenCalledWith(
    expect.objectContaining({
      mediaTypes: ['videos', 'images'],
      allowsMultipleSelection: true,
      orderedSelection: true,
      selectionLimit: 20,
    }),
  );
  expect(mockAdd).toHaveBeenCalledTimes(1);
  expect(mockAdd).toHaveBeenCalledWith(
    [
      { uri: 'z.mov', type: 'video' },
      { uri: 'a.heic', type: 'image' },
      { uri: 'b.mp4', type: 'video' },
    ],
    'd',
    expect.objectContaining({ anchor }),
  );
  expect(mockDelete.mock.calls).toEqual(mixed.map(({ uri }) => [uri]));
  expect(mockToast).not.toHaveBeenCalled();
});

it('keeps the timeline untouched on picker cancel and lets the next selection through', async () => {
  const run = picker();
  mockPick.mockResolvedValueOnce({ canceled: true, assets: null });
  await run('d', anchor);
  expect(mockAdd).not.toHaveBeenCalled();
  expect(mockDelete).not.toHaveBeenCalled();
  await run('d', anchor);
  expect(mockAdd).toHaveBeenCalledTimes(1);
});

it('identifies a skipped video by its selection number', async () => {
  mockAdd.mockResolvedValueOnce({
    draftId: 'd',
    added: ['a', 'b'],
    skipped: [{ index: 0, why: 'no video stream' }],
    cancelled: false,
  });
  await picker()('d', anchor);
  expect(mockToast).toHaveBeenCalledWith({
    kind: 'warning',
    title: 'Added 2 of 3 clips',
    message: 'Skipped item 1. That file isn’t a video Pulse can read.',
  });
});

it('explains the first skipped item and identifies the next one in a partial import', async () => {
  mockAdd.mockResolvedValueOnce({
    draftId: 'd',
    added: ['z'],
    skipped: [
      { index: 1, why: 'file is missing' },
      { index: 2, why: 'no video stream' },
    ],
    cancelled: false,
  });
  await picker()('d', anchor);
  expect(mockToast).toHaveBeenCalledWith({
    kind: 'warning',
    title: 'Added 1 of 3 clips',
    message: 'Skipped item 2. The image’s file is missing. Also skipped item 3.',
  });
});

it('explains the first failure when the entire selection is skipped', async () => {
  mockAdd.mockResolvedValueOnce({
    draftId: null,
    added: [],
    skipped: [
      { index: 0, why: 'no video stream' },
      { index: 1, why: 'file is missing' },
      { index: 2, why: 'conversion failed' },
    ],
    cancelled: false,
  });
  await picker()('d', anchor);
  expect(mockToast).toHaveBeenCalledWith({
    kind: 'error',
    title: 'Added 0 of 3 clips',
    message: 'Skipped item 1. That file isn’t a video Pulse can read. Also skipped items 2, 3.',
  });
});

it('stops on background and reports which part of the selection to retry', async () => {
  mockAdd.mockImplementationOnce(async (_items, _draft, { signal, onAdded }) => {
    onAdded?.('z');
    mockAppStateChange('background');
    expect(signal.aborted).toBe(true);
    return { draftId: 'd', added: ['z'], skipped: [], cancelled: true };
  });
  await picker()('d', anchor);
  expect(mockAlert).toHaveBeenCalledWith(
    'Import stopped',
    expect.stringContaining('Pick the last 2 items again'),
  );
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledTimes(3);
});

it('cleans up picker copies returned to a closed screen without starting an import', async () => {
  mockPick.mockImplementationOnce(async () => {
    mockUnmount();
    return { canceled: false, assets: mixed };
  });
  await picker()('d', anchor);
  expect(mockAdd).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledTimes(3);
});

it('releases large picker copies as they finish and cleans the remainder on interruption', async () => {
  mockPick.mockResolvedValueOnce({
    canceled: false,
    assets: [mixed[0], mixed[1], mixed[0], mixed[2]],
  });
  mockAdd.mockImplementationOnce(async (_items, _draft, { onItemFinished }) => {
    onItemFinished?.(0);
    expect(mockDelete).not.toHaveBeenCalled();
    onItemFinished?.(1);
    expect(mockDelete.mock.calls).toEqual([['a.heic']]);
    onItemFinished?.(2);
    expect(mockDelete.mock.calls).toEqual([['a.heic'], ['z.mov']]);
    return { draftId: 'd', added: ['first', 'second', 'third'], skipped: [], cancelled: true };
  });
  await picker()('d', anchor);
  expect(mockDelete.mock.calls).toEqual([['a.heic'], ['z.mov'], ['b.mp4']]);
});

it('stays busy while the picker prepares its files and stops if they arrive in the background', async () => {
  mockPick.mockImplementationOnce(async () => {
    expect(mockSetProgress).toHaveBeenLastCalledWith('picking');
    mockAppState = 'background';
    return { canceled: false, assets: mixed };
  });
  await picker()('d', anchor);
  expect(mockAdd).not.toHaveBeenCalled();
  expect(mockAlert).toHaveBeenCalledWith('Import stopped', expect.stringContaining('0 of 3 added'));
  expect(mockSetProgress).toHaveBeenLastCalledWith(null);
  expect(mockDelete).toHaveBeenCalledTimes(3);
});

it.each(['video', 'image'] as const)(
  'imports a clipboard %s at the chosen anchor',
  async (type) => {
    const item = { type, uri: 'file:///cache/pasted-media' };
    await picker()('d', anchor, { readClipboard: async () => item });
    expect(mockPermission).not.toHaveBeenCalled();
    expect(mockPick).not.toHaveBeenCalled();
    expect(mockAdd).toHaveBeenCalledWith([item], 'd', expect.objectContaining({ anchor }));
    expect(mockDelete).toHaveBeenCalledWith(item.uri);
  },
);
