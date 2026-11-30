import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));

import { Directory, FileHandle } from '@/test-support/expo-fs-node';

import {
  canSaveToDevice,
  displayName,
  isPickerCancel,
  SAVE_MIME_TYPE,
  saveIntoFolder,
} from './save-to-device';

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

  it('leaves real failures alone', () => {
    expect(isPickerCancel(new Error('ERR_PICKER_CANCELLED'))).toBe(false);
    expect(isPickerCancel({ code: 'ERR_UNABLE_TO_CREATE' })).toBe(false);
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
      displayName('content://com.android.externalstorage.documents/tree/primary%3ADownload%2FPulse'),
    ).toBe('Pulse');
  });

  it('has no name for the top of a volume', () => {
    expect(
      displayName('content://com.android.externalstorage.documents/tree/1A2B-3C4D%3A'),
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
    jest.spyOn(FileHandle.prototype, 'writeBytes').mockImplementationOnce(() => {
      throw new Error('No space left on device');
    });

    await expect(saveIntoFolder(`file://${source}`, new Directory(out))).rejects.toThrow(
      'No space left on device',
    );
    expect(readdirSync(out)).toEqual([]);
  });
});
