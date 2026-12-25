import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ImagePickerAsset, launchImageLibraryAsync } from 'expo-image-picker';
import { Platform } from 'react-native';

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
const mockPermission = jest.fn<() => Promise<{ granted: boolean; accessPrivileges: string }>>();
jest.mock('expo-media-library', () => ({ usePermissions: () => [null, mockPermission] }));
const mockDelete = jest.fn();
jest.mock('@/utils/file-store', () => ({ deleteQuietly: (uri: string) => mockDelete(uri) }));
const mockToast = jest.fn();
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockToast }),
}));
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

function picker(screen: 'editor' | 'recorder' = 'editor') {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Exercise one hook instance with controlled native events.
  return useImportMedia(screen).importMedia;
}
const anchor = () => END;
const mixed: ImagePickerAsset[] = [
  { uri: 'z.mov', width: 640, height: 480, type: 'video' },
  { uri: 'a.heic', width: 640, height: 480, mimeType: 'image/heic' },
  { uri: 'b.mp4', width: 640, height: 480, mimeType: 'video/mp4' },
];
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  Platform.OS = 'ios';
  mockAppState = 'active';
  mockPermission.mockResolvedValue({ granted: true, accessPrivileges: 'limited' });
  mockPick.mockResolvedValue({ canceled: false, assets: mixed });
  mockAdd.mockResolvedValue({
    draftId: 'd',
    added: ['z', 'a', 'b'],
    skipped: [],
    cancelled: false,
  });
});
afterEach(() => {
  jest.restoreAllMocks();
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
      preferredAssetRepresentationMode: 'current',
      shouldDownloadFromNetwork: true,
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
  expect(console.info).toHaveBeenCalledWith('[import] Photos access: limited');
  expect(console.info).toHaveBeenCalledWith(expect.stringContaining('video, image, video'));
  expect(JSON.stringify(jest.mocked(console.info).mock.calls)).not.toMatch(/z\.mov|a\.heic|b\.mp4/);
});

it('keeps the Android picker independent of iOS Photos access and download options', async () => {
  Platform.OS = 'android';
  await picker()('d', anchor);
  expect(mockPermission).not.toHaveBeenCalled();
  expect(mockPick.mock.calls[0][0]?.shouldDownloadFromNetwork).toBeFalsy();
});

it.each<[number, string, string]>([
  [3164, 'Original is in iCloud', 'Download it in Photos, then try again.'],
  [3169, 'Photos couldn’t download the original', 'Check your connection and try again.'],
])(
  'identifies Photos error %i before any clips arrive and permits a retry',
  async (code, title, message) => {
    const run = picker('recorder');
    const error = new Error(
      `UnexpectedException: The operation couldn’t be completed. (PHPhotosErrorDomain error ${code}.)`,
    );
    mockPick.mockRejectedValueOnce(Object.assign(error, { code: 'ERR_UNEXPECTED' }));
    await run('d', anchor);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockSetProgress).toHaveBeenLastCalledWith(null);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /\[import\] import failed after 0 of 0 .*recorder, library, stage=picker, state=active.*code=ERR_UNEXPECTED.*PHPhotosErrorDomain/,
      ),
    );
    expect(mockToast).toHaveBeenCalledWith({ kind: 'error', title, message });
    mockPick.mockResolvedValueOnce({ canceled: false, assets: [mixed[0]] });
    await run('d', anchor);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['Error Domain=PHPhotosErrorDomain Code=3303', 'Photos can’t find the original'],
  ['Impossible de terminer (PHPhotosErrorDomain erreur 3305.)', 'Not enough storage'],
  ['(PHPhotosErrorDomain-Fehler 3164.)', 'Original is in iCloud'],
  ['(NSURLErrorDomain-Fehler -1009.)', 'Photos couldn’t download the original'],
  ['(NSCocoaErrorDomain-Fehler 640.)', 'Not enough storage'],
  ['NSCocoaErrorDomain error -640', 'Photos couldn’t load the selection'],
  ['NSURLErrorDomain error 1009', 'Photos couldn’t load the selection'],
  ['PHPhotosErrorDomain error -3072', 'Photos couldn’t load the selection'],
  ['NSCocoaErrorDomain error 640', 'Not enough storage'],
  ['PHPhotosErrorDomain error 3311', 'Photos access is restricted'],
  ['Error Domain=NSURLErrorDomain Code=-1009', 'Photos couldn’t download the original'],
  ['AnotherDomain error 3164', 'Photos couldn’t load the selection'],
])('explains %s without displaying technical details', async (why, title) => {
  mockPick.mockRejectedValueOnce(new Error(why));
  await picker()('d', anchor);
  expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title }));
  expect(mockAdd).not.toHaveBeenCalled();
});

it('keeps a failed background download visible on return, with a structured Photos error', async () => {
  mockPick.mockImplementationOnce(async () => {
    mockAppState = 'background';
    throw { domain: 'PHPhotosErrorDomain', code: 3169, userInfo: { file: 'private.mov' } };
  });
  await picker()('d', anchor);
  expect(mockAlert).toHaveBeenCalledWith(
    'Photos couldn’t download the original',
    'Check your connection and try again.',
  );
  expect(mockToast).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain('private.mov');
});

it.each(['PHPhotosErrorDomain error 3072', '(PHPhotosErrorDomain-Fehler 3072.)'])(
  'keeps a cancelled Photos request silent for %s',
  async (why) => {
    mockPick.mockRejectedValueOnce(new Error(why));
    await picker()('d', anchor);
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockAlert).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockSetProgress).toHaveBeenLastCalledWith(null);
  },
);

it('explains an empty selection returned without cancellation', async () => {
  mockPick.mockResolvedValueOnce({ canceled: false, assets: [] });
  await picker()('d', anchor);
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'Photos couldn’t load the selection' }),
  );
  expect(mockAdd).not.toHaveBeenCalled();
});

it('distinguishes access failures from picker errors even when no assets were returned', async () => {
  mockPermission.mockRejectedValueOnce(new Error('Access check failed'));
  await picker()('d', anchor);
  expect(mockPick).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('stage=photos-access'));
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'Couldn’t check Photos access' }),
  );
});

it('ignores a failed download after the importing screen has closed', async () => {
  mockPick.mockImplementationOnce(async () => {
    mockUnmount();
    throw new Error('PHPhotosErrorDomain error 3169');
  });
  await picker()('d', anchor);
  expect(mockAlert).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
  expect(mockAdd).not.toHaveBeenCalled();
});

it('keeps other domains and post-picker failures separate from Photos download failures', async () => {
  mockAdd.mockRejectedValueOnce(new Error('OSStatus error 3164'));
  await picker()('d', anchor);
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('stage=timeline'));
  expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Try again.' }));
  expect(mockDelete).toHaveBeenCalledTimes(3);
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
