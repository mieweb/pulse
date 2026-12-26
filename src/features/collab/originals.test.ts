import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { Directory, File } from 'expo-file-system';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hashPulseFileSync } from '@/core/commit-pulse-revision';
import { env } from '@/test-support/expo-fs-node';
import { hashFile, nearby } from './nearby';
import {
  chunkSize,
  originals,
  originalUri,
  projectFolder,
  stageOriginal,
  stageOriginalSync,
  verifyOriginal,
  verifyOriginalSync,
} from './originals';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/core/commit-pulse-revision', () => ({ hashPulseFileSync: jest.fn() }));
jest.mock('./nearby', () => ({ hashFile: jest.fn(), nearby: { available: true } }));

const bytes = randomBytes(2 * chunkSize + 41);
const hash = (input: Uint8Array) => createHash('sha256').update(input).digest('hex');
const id = hash(bytes) + '.mov';
const target = () => new File(originalUri('receiver', id));
const partial = () => new File(target().uri + '.part');
const offset = () => originals.offset('receiver', id);
const available = () => originals.has('receiver', id);

// Like Room, probe with offset zero on every reconnect, then ask for the saved
// offset after each successful write. No download state is held outside the files.
async function receive(from: number) {
  const block = originals.read('sender', id, from)!;
  return originals.write('receiver', id, from, block.total, block.bytes);
}

beforeEach(async () => {
  env.docDir = mkdtempSync(join(tmpdir(), 'pulse-originals-'));
  env.availableDiskSpace = Infinity;
  nearby.available = true;
  jest
    .mocked(hashPulseFileSync)
    .mockReset()
    .mockImplementation((uri) => hash(readFileSync(new URL(uri))));
  jest
    .mocked(hashFile)
    .mockReset()
    .mockImplementation(async (uri) => hash(new File(uri).bytesSync()));
  const source = new File(env.docDir, 'camera.MOV');
  source.write(bytes);
  expect(await stageOriginal('sender', source.uri)).toBe(id);
});
afterEach(() => {
  jest.restoreAllMocks();
  rmSync(env.docDir, { recursive: true, force: true });
  env.docDir = '';
  env.availableDiskSpace = Infinity;
});

it('stages and verifies the same recording without Nearby or reading it into JavaScript', async () => {
  nearby.available = false;
  jest.mocked(hashFile).mockClear();
  const read = jest.spyOn(File.prototype, 'bytesSync');
  const camera = new File(env.docDir, 'camera.MOV');
  expect(stageOriginalSync('receiver', camera.uri)).toBe(id);
  verifyOriginalSync('receiver', id);
  verifyOriginalSync('receiver', id, camera.uri);
  expect(await stageOriginal('receiver', camera.uri)).toBe(id);
  await verifyOriginal('receiver', id);
  expect(new Directory(projectFolder('receiver'), 'media').list().map((f) => f.name)).toEqual([id]);
  expect(camera.exists).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(hashFile).not.toHaveBeenCalled();
});

it('keeps the source and cleans up only its temporary copy on a synchronous staging failure', () => {
  const source = new File(env.docDir, 'audio.part');
  source.write(bytes);
  const media = new Directory(projectFolder('receiver'), 'media');
  jest.mocked(hashPulseFileSync).mockImplementationOnce(() => {
    throw new Error('Interrupted verification');
  });
  expect(() => stageOriginalSync('receiver', source.uri)).toThrow('Interrupted verification');
  expect(media.list()).toHaveLength(0);
  jest.spyOn(File.prototype, 'copySync').mockImplementationOnce((dest) => {
    (dest as File).write('truncated');
  });
  expect(() => stageOriginalSync('receiver', source.uri)).toThrow('copied in full');
  expect(media.list()).toHaveLength(0);
  const staged = stageOriginalSync('receiver', source.uri);
  expect(staged).toBe(hash(bytes) + '.part');
  const saved = new File(originalUri('receiver', staged));
  saved.write('retain for recovery');
  expect(() => stageOriginalSync('receiver', source.uri)).toThrow('damaged');
  expect(() => verifyOriginalSync('receiver', staged)).toThrow('damaged');
  expect(() => verifyOriginalSync('receiver', id, saved.uri)).toThrow('damaged');
  expect(() => verifyOriginalSync('receiver', id + '/../', source.uri)).toThrow('Invalid media ID');
  expect(media.list().map((file) => file.name)).toEqual([staged]);
  expect(saved.textSync()).toBe('retain for recovery');
  expect(source.size).toBe(bytes.length);
});

it('preserves .part as a legitimate original extension and removes only its own staging files', async () => {
  const source = new File(env.docDir, 'audio.part');
  source.write(bytes);
  const staged = await stageOriginal('receiver', source.uri);
  expect(staged).toBe(hash(bytes) + '.part');
  expect(await stageOriginal('receiver', source.uri)).toBe(staged);
  expect(new File(originalUri('receiver', staged)).size).toBe(bytes.length);
  jest.mocked(hashFile).mockRejectedValueOnce(new Error('hash unavailable'));
  await expect(stageOriginal('receiver', source.uri)).rejects.toThrow('hash unavailable');
  expect(new Directory(projectFolder('receiver'), 'media').list().map((f) => f.name)).toEqual([
    staged,
  ]);
  expect(source.exists).toBe(true);
});

it('recovers a crash after the last byte by verifying and publishing the completed partial on the first probe', async () => {
  expect(await receive(0)).toBe(false);
  expect(await receive(offset())).toBe(false);
  jest.mocked(hashFile).mockRejectedValueOnce(new Error('interrupted before verification'));
  await expect(receive(offset())).rejects.toThrow('interrupted');
  expect(offset()).toBe(bytes.length);
  expect(available()).toBe(false);
  expect(originals.read('sender', id, offset())).toBeNull();
  // Publication needs no second copy or additional free space.
  env.availableDiskSpace = 0;
  expect(await receive(0)).toBe(true);
  expect(hashFile).toHaveBeenLastCalledWith(partial().uri);
  expect(partial().exists).toBe(false);
  expect(hash(target().bytesSync())).toBe(hash(bytes));
});

it('keeps a non-aligned prefix across reconnects and requires space only for the remaining bytes', async () => {
  expect(await receive(0)).toBe(false);
  partial().write(bytes.subarray(chunkSize, chunkSize + 17), { append: true });
  const saved = chunkSize + 17;
  env.availableDiskSpace = bytes.length - saved - 1;
  await expect(receive(0)).rejects.toThrow('space');
  expect(offset()).toBe(saved);
  await expect(receive(chunkSize)).rejects.toThrow('Incomplete');
  env.availableDiskSpace++;
  expect(await receive(0)).toBe(false);
  expect(offset()).toBe(saved);
  expect(await receive(offset())).toBe(false);
  expect(await receive(offset())).toBe(true);
  expect(hash(target().bytesSync())).toBe(hash(bytes));
});

it.each([0, 17])(
  'restarts a corrupted complete partial with %i trailing bytes from the probe',
  async (extra) => {
    expect(await receive(0)).toBe(false);
    partial().write(new Uint8Array(bytes.length + extra));
    expect(await receive(0)).toBe(false);
    expect(available()).toBe(false);
    expect(offset()).toBe(chunkSize);
    expect(await receive(offset())).toBe(false);
    expect(await receive(offset())).toBe(true);
    expect(hash(target().bytesSync())).toBe(hash(bytes));
  },
);

it('rejects truncated chunks and never promotes a corrupt prefix or overwrites a damaged published original', async () => {
  await expect(
    originals.write('receiver', id, 0, bytes.length, bytes.subarray(0, 3)),
  ).rejects.toThrow('Incomplete');
  expect(partial().exists).toBe(false);
  expect(await receive(0)).toBe(false);
  partial().write(new Uint8Array(chunkSize));
  expect(await receive(0)).toBe(false);
  expect(await receive(offset())).toBe(false);
  await expect(receive(offset())).rejects.toThrow('verification failed');
  expect(available()).toBe(false);
  expect(partial().exists).toBe(false);
  target().write('retain for recovery');
  await expect(receive(0)).rejects.toThrow('damaged');
  expect(target().textSync()).toBe('retain for recovery');
});
