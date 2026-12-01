import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Directory } from 'expo-file-system';

import { File } from '@/test-support/expo-fs-node';

import {
  canSaveToDevice,
  displayName,
  isPickerCancel,
  SAVE_MIME_TYPE,
  saveIntoFolder,
  savedToast,
  saveToDevice,
} from './save-to-device';

// The Node-fs stand-in, with `Directory.pickDirectoryAsync` set per test below.
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));

describe('canSaveToDevice', () => {
  it('is Android only: iOS saves from its share sheet', () => {
    expect(canSaveToDevice('android')).toBe(true);
    expect(canSaveToDevice('ios')).toBe(false);
    expect(canSaveToDevice('web')).toBe(false);
  });
});

describe('SAVE_MIME_TYPE', () => {
  it('is the generic type, so the provider keeps the .pulse name', () => {
    expect(SAVE_MIME_TYPE).toBe('application/octet-stream');
  });
});

describe('isPickerCancel', () => {
  it('matches the folder picker’s cancel', () => {
    expect(isPickerCancel({ code: 'ERR_PICKER_CANCELLED', message: 'cancelled' })).toBe(true);
  });

  it('matches it in a minified release build, where the inferred code is renamed', () => {
    // As logged on a Galaxy S24 release build: Expo wraps the native message.
    const error = Object.assign(
      new Error(
        "Call to function 'FileSystem.pickDirectoryAsync' has been rejected.\n→ Caused by: The file picker was cancelled by the user",
      ),
      { code: 'ERR_Z' },
    );
    expect(isPickerCancel(error)).toBe(true);
  });

  it('leaves real failures alone', () => {
    expect(isPickerCancel(new Error('ERR_PICKER_CANCELLED'))).toBe(false);
    expect(isPickerCancel({ code: 'ERR_UNABLE_TO_CREATE' })).toBe(false);
    expect(isPickerCancel({ code: 'ERR_Z', message: 'Unable to create file' })).toBe(false);
    expect(isPickerCancel(null)).toBe(false);
    expect(isPickerCancel('ERR_PICKER_CANCELLED')).toBe(false);
  });
});

describe('displayName', () => {
  const tree = 'content://com.android.externalstorage.documents/tree/primary%3ADocuments';

  it('reads a saved document’s name from its encoded id', () => {
    expect(
      displayName(`${tree}/document/primary%3ADocuments%2Fpulse-draft-Trip-1764500000000.pulse`),
    ).toBe('pulse-draft-Trip-1764500000000.pulse');
  });

  it('keeps the provider’s " (1)" and spaces', () => {
    expect(
      displayName(`${tree}/document/primary%3ADocuments%2FPulse%2Fpulse-backup-1%20(1).pulse`),
    ).toBe('pulse-backup-1 (1).pulse');
  });

  it('names a picked folder, with or without a trailing slash', () => {
    expect(displayName(tree)).toBe('Documents');
    expect(displayName(`${tree}/`)).toBe('Documents');
    expect(
      displayName(
        'content://com.android.externalstorage.documents/tree/primary%3ADownload%2FPulse',
      ),
    ).toBe('Pulse');
  });

  it('has no name for the top of a volume', () => {
    expect(
      displayName('content://com.android.externalstorage.documents/tree/1A2B-3C4D%3A'),
    ).toBeNull();
  });

  it('has no name for another provider’s opaque id', () => {
    expect(
      displayName('content://com.android.providers.downloads.documents/document/msf%3A123'),
    ).toBeNull();
  });

  it('reads a plain file URI', () => {
    expect(displayName('file:///data/cache/pulse-exports/drafts-1/pulse-library-1.pulse')).toBe(
      'pulse-library-1.pulse',
    );
  });
});

describe('saveIntoFolder', () => {
  let base: string;
  let out: string;
  let source: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'pulse-save-to-device-'));
    out = join(base, 'Documents');
    source = join(base, 'pulse-backup-1764500000000.pulse');
    new Directory(out).create();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(base, { recursive: true, force: true });
  });

  it('copies the file whole under its own name, over several pieces', async () => {
    // Larger than one 4 MiB piece, and not a multiple of it.
    const bytes = Buffer.alloc(9 * 1024 * 1024 + 123);
    for (let i = 0; i < bytes.length; i += 4096) bytes[i] = i % 251;
    writeFileSync(source, bytes);

    const name = await saveIntoFolder(`file://${source}`, new Directory(out));

    expect(name).toBe('pulse-backup-1764500000000.pulse');
    expect(readFileSync(join(out, name)).equals(bytes)).toBe(true);
  });

  it('saves an empty file', async () => {
    writeFileSync(source, '');
    const name = await saveIntoFolder(`file://${source}`, new Directory(out));
    expect(readFileSync(join(out, name)).length).toBe(0);
  });

  it('removes the partial file when a write fails', async () => {
    writeFileSync(source, Buffer.alloc(5 * 1024 * 1024));
    jest.spyOn(File.prototype, 'write').mockImplementationOnce(() => {
      throw new Error('No space left on device');
    });

    await expect(saveIntoFolder(`file://${source}`, new Directory(out))).rejects.toThrow(
      'No space left on device',
    );
    expect(readdirSync(out)).toEqual([]);
  });
});

describe('saveToDevice', () => {
  let base: string;
  let out: string;
  let built: string;
  const pick = jest.fn<(initialUri?: string) => Promise<Directory>>();
  const build = jest.fn(async () => {
    writeFileSync(built, 'zip bytes');
    return `file://${built}`;
  });

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'pulse-save-to-device-'));
    out = join(base, 'Documents');
    built = join(base, 'pulse-draft-Trip-1764500000000.pulse');
    new Directory(out).create();
    pick.mockReset();
    build.mockClear();
    (Directory as unknown as { pickDirectoryAsync: typeof pick }).pickDirectoryAsync = pick;
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('asks for the folder first: cancelling builds nothing and saves nothing', async () => {
    pick.mockRejectedValue({ code: 'ERR_PICKER_CANCELLED', message: 'cancelled' });

    await expect(saveToDevice(build)).resolves.toBeNull();
    expect(build).not.toHaveBeenCalled();
    expect(readdirSync(out)).toEqual([]);
  });

  it('builds, saves into the picked folder and clears the built copy', async () => {
    pick.mockResolvedValue(new Directory(out));

    const saved = await saveToDevice(build);

    expect(saved).toEqual({ name: 'pulse-draft-Trip-1764500000000.pulse', folder: 'Documents' });
    expect(readFileSync(join(out, saved!.name), 'utf8')).toBe('zip bytes');
    expect(existsSync(built)).toBe(false);
  });

  it('passes a picker failure on', async () => {
    pick.mockRejectedValue(new Error('No activity found'));
    await expect(saveToDevice(build)).rejects.toThrow('No activity found');
    expect(build).not.toHaveBeenCalled();
  });

  it('clears the built copy when the save fails', async () => {
    pick.mockResolvedValue(new Directory(join(base, 'gone'))); // no such folder: create fails

    await expect(saveToDevice(build)).rejects.toThrow();
    expect(existsSync(built)).toBe(false);
  });
});

describe('savedToast', () => {
  it('says where it went, then the name', () => {
    expect(savedToast({ name: 'pulse-library-1.pulse', folder: 'Documents' })).toEqual({
      title: 'Saved to Documents',
      message: 'pulse-library-1.pulse',
    });
    expect(savedToast({ name: 'pulse-library-1.pulse', folder: null })).toEqual({
      title: 'Saved to device',
      message: 'pulse-library-1.pulse',
    });
  });
});
