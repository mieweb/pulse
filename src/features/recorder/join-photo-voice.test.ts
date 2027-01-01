import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { env, FileHandle } from '@/test-support/expo-fs-node';
import { joinPhotoVoice, type PhotoVoiceTake } from './join-photo-voice';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'joined' }));
const mockExtract = jest.fn<typeof import('@mieweb/pulse-editor').extractAudio>();
jest.mock(
  '@mieweb/pulse-editor',
  () => ({ extractAudio: (...args: Parameters<typeof mockExtract>) => mockExtract(...args) }),
  { virtual: true },
);

function thought(name: string): PhotoVoiceTake {
  const file = join(env.cacheDir, name);
  writeFileSync(file, name);
  return { uri: pathToFileURL(file).href, durationMs: 1000 };
}

const pcm = (data: ArrayBuffer) => ({ data, sampleRate: 44_100, durationMs: 1000 });

describe('joining a photo’s narration', () => {
  beforeEach(() => {
    env.cacheDir = mkdtempSync(join(tmpdir(), 'pulse-photo-voice-'));
    mockExtract.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(env.cacheDir, { recursive: true, force: true });
  });

  it('requires a thought and avoids any conversion for a single measured M4A', async () => {
    await expect(joinPhotoVoice([])).rejects.toThrow('No narration');
    const one = thought('one.m4a');
    await expect(joinPhotoVoice([one])).resolves.toBe(one);
    expect(mockExtract).not.toHaveBeenCalled();
    expect(readdirSync(env.cacheDir)).toEqual(['one.m4a']);
  });

  it('writes consecutive PCM samples in press order and measures the resulting WAV', async () => {
    const thoughts = [thought('two.m4a'), thought('one.m4a')];
    const first = new Int16Array(44_100);
    first.fill(-1200);
    const second = new Int16Array(22_050);
    second.fill(3150);
    mockExtract.mockResolvedValueOnce(pcm(first.buffer)).mockResolvedValueOnce(pcm(second.buffer));

    const joined = await joinPhotoVoice(thoughts);
    expect(mockExtract.mock.calls).toEqual(
      thoughts.map(({ uri }) => [uri, { sampleRate: 44_100 }]),
    );
    expect(joined.durationMs).toBe(1500);
    expect(joined.uri).toMatch(/\.wav$/);
    const file = readFileSync(fileURLToPath(joined.uri));
    expect(file.toString('ascii', 0, 4)).toBe('RIFF');
    expect(file.readUInt32LE(4)).toBe(file.length - 8);
    expect(file.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect(file.readUInt32LE(16)).toBe(16);
    expect(file.readUInt16LE(20)).toBe(1);
    expect(file.readUInt16LE(22)).toBe(1);
    expect(file.readUInt32LE(24)).toBe(44_100);
    expect(file.readUInt32LE(28)).toBe(88_200);
    expect(file.readUInt16LE(32)).toBe(2);
    expect(file.readUInt16LE(34)).toBe(16);
    expect(file.toString('ascii', 36, 40)).toBe('data');
    expect(file.readUInt32LE(40)).toBe(file.length - 44);
    expect(
      file
        .subarray(44)
        .equals(Buffer.concat([Buffer.from(first.buffer), Buffer.from(second.buffer)])),
    ).toBe(true);
    expect(thoughts.map(({ uri }) => readFileSync(fileURLToPath(uri), 'utf8'))).toEqual([
      'two.m4a',
      'one.m4a',
    ]);
  });

  it('writes a long thought in bounded chunks without duplicating a boundary sample', async () => {
    const samples = new Uint8Array(1024 * 1024 + 2);
    samples.set([1, 2, 3, 4], samples.length - 4);
    mockExtract
      .mockResolvedValueOnce(pcm(samples.buffer))
      .mockResolvedValueOnce(pcm(Uint8Array.of(5, 6).buffer));
    const writes = jest.spyOn(FileHandle.prototype, 'writeBytes');
    const joined = await joinPhotoVoice([thought('first.m4a'), thought('last.m4a')]);
    expect(writes.mock.calls.every(([bytes]) => bytes.length <= 1024 * 1024)).toBe(true);
    const file = readFileSync(fileURLToPath(joined.uri));
    expect(file.length).toBe(44 + samples.length + 2);
    expect(joined.durationMs).toBeCloseTo(((samples.length + 2) * 1000) / 88_200, 8);
    expect([...file.subarray(-6)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('removes a partial output on decode failure and can retry both originals', async () => {
    const thoughts = [thought('one.m4a'), thought('two.m4a')];
    mockExtract
      .mockResolvedValueOnce(pcm(new ArrayBuffer(64)))
      .mockRejectedValueOnce(new Error('decoder stopped'));
    await expect(joinPhotoVoice(thoughts)).rejects.toThrow('decoder stopped');
    expect(readdirSync(env.cacheDir).sort()).toEqual(['one.m4a', 'two.m4a']);
    mockExtract.mockResolvedValue(pcm(new ArrayBuffer(882)));
    await expect(joinPhotoVoice(thoughts)).resolves.toMatchObject({ durationMs: 20 });
  });

  it('closes and removes the output when a write fails, keeping both M4As', async () => {
    const close = jest.spyOn(FileHandle.prototype, 'close');
    jest.spyOn(FileHandle.prototype, 'writeBytes').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(joinPhotoVoice([thought('one.m4a'), thought('two.m4a')])).rejects.toThrow(
      'disk full',
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(readdirSync(env.cacheDir).sort()).toEqual(['one.m4a', 'two.m4a']);
  });

  it.each([0, 3])(
    'refuses %i bytes of incomplete PCM instead of losing a thought',
    async (size) => {
      mockExtract.mockResolvedValue(pcm(new ArrayBuffer(size)));
      await expect(joinPhotoVoice([thought('one.m4a'), thought('two.m4a')])).rejects.toThrow(
        'decoded',
      );
      expect(readdirSync(env.cacheDir).sort()).toEqual(['one.m4a', 'two.m4a']);
    },
  );
});
