import { beforeEach, expect, it, jest } from '@jest/globals';
import { frames } from '@mieweb/pulse-editor';

import { createDraft, deleteDraft } from '@/db/drafts';
import { addMediaClips } from '@/features/recorder/add-media-clips';
import { deleteQuietly } from '@/utils/file-store';
import { createFrameReply } from './create-frame-reply';

jest.mock('@mieweb/pulse-editor', () => ({ frames: jest.fn() }), { virtual: true });
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test' }));
const mockWrite = jest.fn();
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    uri: string;
    constructor(parent: string, name: string) {
      this.uri = parent + '/' + name;
    }
    write = mockWrite;
  },
}));
jest.mock('@/utils/file-store', () => ({ deleteQuietly: jest.fn() }));
jest.mock('@/features/recorder/add-media-clips', () => ({ addMediaClips: jest.fn() }));
const mockSegments = jest.fn<() => Promise<string[]>>();
jest.mock('@/db/drafts', () => ({
  createDraft: jest.fn(),
  deleteDraft: jest.fn(),
  segmentsForDraft: () => mockSegments(),
}));

const source = 'https://vault.example/artifacts/abc?token=private';
const jpeg = 'file:///cache/reply-test.jpg';
const frame = {
  data: new Uint8Array([255, 216, 255]).buffer,
  width: 1080,
  height: 1920,
  timeMs: 12780,
  actualMs: 12767,
};
let controller: AbortController;
const reply = () => createFrameReply(source, 12780.25, controller.signal);

beforeEach(() => {
  jest.resetAllMocks();
  controller = new AbortController();
  jest.mocked(frames).mockResolvedValue([frame]);
  jest.mocked(createDraft).mockResolvedValue('draft');
  mockSegments.mockResolvedValue([]);
  jest.mocked(addMediaClips).mockImplementation(async (_, create) => ({
    draftId: typeof create === 'function' ? await create() : create,
    added: ['still'],
    cancelled: false,
    skipped: [],
  }));
});

it('uses the precise playhead for decoding and imports only a local still into a new project', async () => {
  await expect(reply()).resolves.toBe('draft');
  expect(frames).toHaveBeenCalledWith(
    source,
    expect.objectContaining({ timesMs: [12780], toleranceMs: 0 }),
  );
  expect(mockWrite).toHaveBeenCalledWith(new Uint8Array(frame.data));
  expect(addMediaClips).toHaveBeenCalledWith([{ uri: jpeg, type: 'image' }], expect.any(Function), {
    signal: controller.signal,
  });
  expect(createDraft).toHaveBeenCalledWith({
    name: 'Reply at 0:12',
    replyTo: { source: 'https://vault.example/artifacts/abc', atMs: 12780 },
  });
  expect(deleteQuietly).toHaveBeenCalledWith(jpeg);
  expect(deleteDraft).not.toHaveBeenCalled();
});

it('indexes the bundled example without storing its installation-specific path', async () => {
  await createFrameReply('file:///private/application/example.mp4', 0, controller.signal);
  expect(createDraft).toHaveBeenCalledWith({
    name: 'Reply at 0:00',
    replyTo: { source: 'mp4-example', atMs: 0 },
  });
});

it('keeps credentials out of errors and creates no draft on a failed seek', async () => {
  jest.mocked(frames).mockRejectedValue(new Error(source));
  await expect(reply()).rejects.toEqual(new Error('Couldn’t create a reply from this frame.'));
  expect(createDraft).not.toHaveBeenCalled();
  expect(deleteQuietly).not.toHaveBeenCalled();
});

it('does not send an unavailable playhead to the native decoder', async () => {
  await expect(createFrameReply(source, NaN, controller.signal)).rejects.toThrow();
  expect(frames).not.toHaveBeenCalled();
});

it('reports an unreadable still as a failure and removes the temporary JPEG', async () => {
  jest.mocked(addMediaClips).mockResolvedValue({
    draftId: null,
    added: [],
    cancelled: false,
    skipped: [{ index: 0, why: 'Unreadable image' }],
  });
  await expect(reply()).rejects.toThrow('Couldn’t create a reply from this frame.');
  expect(createDraft).not.toHaveBeenCalled();
  expect(deleteQuietly).toHaveBeenCalledWith(jpeg);
});

it('skips writing a frame delivered after cancellation', async () => {
  const pending = reply();
  controller.abort();
  await expect(pending).resolves.toBeNull();
  expect(mockWrite).not.toHaveBeenCalled();
  expect(addMediaClips).not.toHaveBeenCalled();
  await expect(reply()).resolves.toBeNull();
  expect(frames).toHaveBeenCalledTimes(1);
});

it('leaves no draft or partial JPEG if no frame was decoded or the file write failed', async () => {
  jest.mocked(frames).mockResolvedValueOnce([]);
  await expect(reply()).rejects.toThrow();
  expect(mockWrite).not.toHaveBeenCalled();
  mockWrite.mockImplementationOnce(() => {
    throw new Error('Full');
  });
  await expect(reply()).rejects.toThrow();
  expect(deleteQuietly).toHaveBeenCalledWith(jpeg);
  expect(createDraft).not.toHaveBeenCalled();
});

it('drops only the newly created empty draft when cancelled during insert', async () => {
  jest.mocked(addMediaClips).mockImplementation(async (_, create) => {
    const draftId = typeof create === 'function' ? await create() : create;
    controller.abort();
    return { draftId, added: [], cancelled: true, skipped: [] };
  });
  await expect(reply()).resolves.toBeNull();
  expect(deleteDraft).toHaveBeenCalledWith('draft');
  expect(deleteQuietly).toHaveBeenCalledWith(jpeg);
});

it('preserves a committed beat if the import reports an error after insertion', async () => {
  mockSegments.mockResolvedValue(['still']);
  jest.mocked(addMediaClips).mockImplementation(async (_, create) => {
    if (typeof create === 'function') await create();
    throw new Error('write failed');
  });
  await expect(reply()).rejects.toThrow('Couldn’t create a reply from this frame.');
  expect(mockSegments).toHaveBeenCalled();
  expect(deleteDraft).not.toHaveBeenCalled();
  expect(deleteQuietly).toHaveBeenCalledWith(jpeg);
});
