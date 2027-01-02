import { afterAll, beforeEach, expect, it, jest } from '@jest/globals';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Platform } from 'react-native';

import { readTitleCard } from '@/db/title-card';
import { env } from '@/test-support/expo-fs-node';
import { embeddedJpeg, sampleCard } from '@/test-support/title-card-fixture';
import { withTitleCardFile } from './title-card-file';
import { renderTitleCard, titleCardFrameJpeg } from './title-card';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test' }));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('@/db/title-card', () => ({ readTitleCard: jest.fn() }));
const mockThumbnail =
  jest.fn<(uri: string, options: { timeMs: number }) => Promise<{ uri: string }>>();
jest.mock(
  '@mieweb/pulse-editor',
  () => ({
    thumbnail: (...args: Parameters<typeof mockThumbnail>) => mockThumbnail(...args),
  }),
  { virtual: true },
);

const root = mkdtempSync(join(tmpdir(), 'pulse-local-title-card-'));
const render = join(__dirname, '../../../pages/examples/pulse-beats/example.mp4');
const frame = join(root, 'grab.jpg');
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  Object.assign(Platform, { OS: 'ios' });
  env.cacheDir = root;
  mockThumbnail.mockReset();
  jest.mocked(readTitleCard).mockReset();
});

it.each<[string, number]>([
  ['ios', 4966.666],
  ['android', 4966],
])('extracts the selected frame on %s and preserves the render', async (os, seekMs) => {
  Object.assign(Platform, { OS: os });
  const source = readFileSync(render);
  mockThumbnail.mockImplementation(async () => {
    writeFileSync(frame, sampleCard);
    return { uri: frame };
  });
  jest.mocked(readTitleCard).mockResolvedValue({ kind: 'frame', timeMs: 4966.666 });
  let path = '';
  await withTitleCardFile('draft', render, async (uri) => {
    path = fileURLToPath(uri);
    expect(path).not.toBe(render);
    expect(embeddedJpeg(readFileSync(path))).toEqual(sampleCard);
  });
  expect(mockThumbnail).toHaveBeenCalledTimes(1);
  expect(mockThumbnail).toHaveBeenLastCalledWith(
    'file://' + render,
    expect.objectContaining({ timeMs: seekMs }),
  );
  expect(existsSync(frame)).toBe(false);
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(render).equals(source)).toBe(true);
});

it('preserves an iOS sub-millisecond position and applies the current edits to a small Home cover', async () => {
  mockThumbnail.mockImplementation(async () => {
    writeFileSync(frame, sampleCard);
    return { uri: frame };
  });
  const clip = {
    uri: render,
    startMs: 0,
    endMs: 6000,
    speed: 1,
    muted: false,
    rotation: 90,
    flipped: true,
    crop: { x: 0.1, y: 0, w: 0.5, h: 1 },
  };
  await expect(titleCardFrameJpeg(render, 4999.8, { clip, small: true })).resolves.toEqual(
    sampleCard,
  );
  expect(mockThumbnail).toHaveBeenCalledWith(
    'file://' + render,
    expect.objectContaining({
      timeMs: 4999.8,
      maxWidth: 256,
      maxHeight: 256,
      rotation: 90,
      flipped: true,
      crop: clip.crop,
    }),
  );
  expect(existsSync(frame)).toBe(false);
});

it('retries an oversized frame at a smaller size and rejects a removed moment before handing off a file', async () => {
  mockThumbnail
    .mockImplementationOnce(async () => {
      writeFileSync(frame, Buffer.alloc(512 * 1024 + 1));
      return { uri: frame };
    })
    .mockImplementationOnce(async () => {
      expect(existsSync(frame)).toBe(false);
      writeFileSync(frame, sampleCard);
      return { uri: frame };
    });
  expect(await renderTitleCard({ kind: 'frame', timeMs: 800 }, render)).toEqual(sampleCard);
  expect(mockThumbnail).toHaveBeenLastCalledWith(
    'file://' + render,
    expect.objectContaining({ timeMs: 800, maxWidth: 960 }),
  );
  jest.mocked(readTitleCard).mockResolvedValue({ kind: 'cut' });
  const use = jest.fn<() => Promise<void>>();
  await expect(withTitleCardFile('draft', render, use)).rejects.toThrow('was cut');
  expect(use).not.toHaveBeenCalled();
});

it('preserves the original URI without a card and removes a failed share without removing the source', async () => {
  jest.mocked(readTitleCard).mockResolvedValueOnce(null);
  const use = jest.fn(async (_uri: string) => {});
  await withTitleCardFile('draft', render, use);
  expect(use).toHaveBeenCalledWith('file://' + render);
  jest
    .mocked(readTitleCard)
    .mockResolvedValue({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
  let path = '';
  await expect(
    withTitleCardFile(
      'draft',
      render,
      async (uri) => {
        path = fileURLToPath(uri);
        expect(embeddedJpeg(readFileSync(path))).toEqual(sampleCard);
        throw new Error('Interrupted');
      },
      'share',
    ),
  ).rejects.toThrow('Interrupted');
  expect(mockThumbnail).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(false);
  expect(existsSync(render)).toBe(true);
});

it('leaves the shared Android file readable after the chooser finishes', async () => {
  Object.assign(Platform, { OS: 'android' });
  jest
    .mocked(readTitleCard)
    .mockResolvedValue({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
  let path = '';
  await withTitleCardFile(
    'draft',
    render,
    async (uri) => {
      path = fileURLToPath(uri);
    },
    'share',
  );
  expect(embeddedJpeg(readFileSync(path))).toEqual(sampleCard);
});
