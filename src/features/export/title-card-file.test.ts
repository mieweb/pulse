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
import { titleCardFrame } from './title-card';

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
  env.cacheDir = root;
  mockThumbnail.mockReset();
  jest.mocked(readTitleCard).mockReset();
});

it('uses a selected moment from the finished render, cleans up temporary files and preserves the source', async () => {
  const source = readFileSync(render);
  const grab = async () => {
    writeFileSync(frame, sampleCard);
    return { uri: frame };
  };
  mockThumbnail.mockImplementation(grab);
  jest.mocked(readTitleCard).mockResolvedValue({ kind: 'frame', timeMs: 13000 });
  const preview = await titleCardFrame(render, 13000);
  expect(existsSync(frame)).toBe(false);
  let path = '';
  await withTitleCardFile('draft', render, 36000, async (uri) => {
    path = fileURLToPath(uri);
    expect(path).not.toBe(render);
    expect(embeddedJpeg(readFileSync(path)).toString('base64')).toBe(preview);
  });
  expect(mockThumbnail).toHaveBeenCalledTimes(2);
  expect(mockThumbnail).toHaveBeenLastCalledWith(
    'file://' + render,
    expect.objectContaining({ timeMs: 13000 }),
  );
  expect(existsSync(frame)).toBe(false);
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(render).equals(source)).toBe(true);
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
  expect(await titleCardFrame(render, 800)).toBe(sampleCard.toString('base64'));
  expect(mockThumbnail).toHaveBeenLastCalledWith(
    'file://' + render,
    expect.objectContaining({ timeMs: 800, maxWidth: 960 }),
  );
  jest.mocked(readTitleCard).mockResolvedValue({ kind: 'cut' });
  const use = jest.fn<() => Promise<void>>();
  await expect(withTitleCardFile('draft', render, 36000, use)).rejects.toThrow('was cut');
  expect(use).not.toHaveBeenCalled();
});

it('preserves the original URI without a card and removes a failed share without removing the source', async () => {
  jest.mocked(readTitleCard).mockResolvedValueOnce(null);
  const use = jest.fn(async (_uri: string) => {});
  await withTitleCardFile('draft', render, 36000, use);
  expect(use).toHaveBeenCalledWith('file://' + render);
  jest
    .mocked(readTitleCard)
    .mockResolvedValue({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
  let path = '';
  await expect(
    withTitleCardFile(
      'draft',
      render,
      36000,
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
  try {
    jest
      .mocked(readTitleCard)
      .mockResolvedValue({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
    let path = '';
    await withTitleCardFile(
      'draft',
      render,
      36000,
      async (uri) => {
        path = fileURLToPath(uri);
      },
      'share',
    );
    expect(embeddedJpeg(readFileSync(path))).toEqual(sampleCard);
  } finally {
    Object.assign(Platform, { OS: 'ios' });
  }
});
