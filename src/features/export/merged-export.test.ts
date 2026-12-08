import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';

// In-memory stand-ins for the draft row (`merged_signature` / `merged_duration_ms` /
// `upload_status`) and the `drafts/{id}/export.mp4` file.
const mockRow: {
  signature: string | null;
  durationMs: number | null;
  uploadStatus: string | null;
} = { signature: null, durationMs: null, uploadStatus: null };
const mockFile: { exists: boolean; from: string | null } = { exists: false, from: null };

const mockDelete = jest.fn();

const mockVoiceover = {
  takes: [] as import('@/db/schema').VoiceoverTake[],
  sourceMuted: false,
  voiceoverMuted: false,
};
jest.mock('@/db/voiceovers', () => ({ getVoiceover: async () => ({ ...mockVoiceover }) }));

jest.mock('@/db/drafts', () => ({
  getMergedExport: async () => ({ signature: mockRow.signature, durationMs: mockRow.durationMs }),
  setMergedExport: async (_id: string, m: { signature: string; durationMs: number } | null) => {
    mockRow.signature = m?.signature ?? null;
    mockRow.durationMs = m?.durationMs ?? null;
  },
  getDraftUploadStatus: async () => mockRow.uploadStatus,
}));
jest.mock('@/utils/file-store', () => ({
  toFileUri: (p: string) => (p.startsWith('file://') ? p : 'file://' + p),
  deleteQuietly: (p: string) => mockDelete(p),
  absolutize: (p: string) => `file:///docs/${p}`,
  exportRelPath: (id: string) => `drafts/${id}/export.mp4`,
  exportFileExists: () => mockFile.exists,
  persistExportFile: async (id: string, from: string) => {
    mockFile.exists = true;
    mockFile.from = from;
    return `file:///docs/drafts/${id}/export.mp4`;
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before these load */
import { exportSignature, mergedSignature } from '@/core/media/merge-signature';
import { resolveMergedExport } from './merged-export';
import type { VoiceoverMix } from '@/core/media/voiceover';
/* eslint-enable import/first */

const EXPORT = 'file:///docs/drafts/d1/export.mp4';
const seg = (id: string, over: Partial<Segment> = {}): Segment =>
  ({
    id,
    originalFilename: `${id}.mp4`,
    editedFilename: null,
    durationMs: 1000,
    ...over,
  }) as Segment;
const clips = [seg('a'), seg('b')];
const AUDIO = { sampleRate: 48000, channels: 1 };

const mergeTo = (path: string, durationMs = 2000) => jest.fn(async () => ({ path, durationMs }));

beforeEach(() => {
  Object.assign(mockVoiceover, { takes: [], sourceMuted: false, voiceoverMuted: false });
  Object.assign(mockRow, { signature: null, durationMs: null, uploadStatus: null });
  Object.assign(mockFile, { exists: false, from: null });
  mockDelete.mockClear();
});

describe('resolveMergedExport', () => {
  it('merges once and persists the result when nothing is stored', async () => {
    const merge = mergeTo('/cache/m1.mp4');
    await expect(resolveMergedExport('d1', clips, AUDIO, merge)).resolves.toEqual({
      path: EXPORT,
      durationMs: 2000,
    });
    expect(merge).toHaveBeenCalledTimes(1);
    expect(mockFile.from).toBe('/cache/m1.mp4');
    expect(mockRow).toMatchObject({ signature: exportSignature(clips, AUDIO), durationMs: 2000 });
  });

  it('reuses the stored export for unchanged clips — no merge', async () => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/m1.mp4'));
    const merge = mergeTo('/cache/m2.mp4');
    await expect(resolveMergedExport('d1', [seg('a'), seg('b')], AUDIO, merge)).resolves.toEqual({
      path: EXPORT,
      durationMs: 2000,
    });
    expect(merge).not.toHaveBeenCalled();
  });

  it('merges exactly once again after the clips change', async () => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/m1.mp4'));
    const trimmed = [seg('a', { editedFilename: 'a.edited.1.mp4' }), seg('b')];
    const merge = mergeTo('/cache/m2.mp4', 1500);
    await resolveMergedExport('d1', trimmed, AUDIO, merge);
    await resolveMergedExport('d1', trimmed, AUDIO, merge);
    expect(merge).toHaveBeenCalledTimes(1);
    expect(mockRow).toMatchObject({ signature: exportSignature(trimmed, AUDIO), durationMs: 1500 });
  });

  // Undoing edits restores the exact effective files, so the saved video is reused.
  it.each([
    ['reordering back', [seg('b'), seg('a')]],
    ['resetting a trim', [seg('a', { editedFilename: 'a.edited.1.mp4' }), seg('b')]],
    ['deleting an added clip', [seg('a'), seg('b'), seg('c')]],
  ])('reuses the export after %s', async (_label, edited) => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/m1.mp4'));
    // The edited arrangement is never exported (the user goes straight back), then undone.
    expect(mergedSignature(edited)).not.toBe(mergedSignature(clips));
    const merge = mergeTo('/cache/m2.mp4');
    await expect(resolveMergedExport('d1', [seg('a'), seg('b')], AUDIO, merge)).resolves.toEqual({
      path: EXPORT,
      durationMs: 2000,
    });
    expect(merge).not.toHaveBeenCalled();
  });

  it('only remembers the last merge — an exported edit replaces it', async () => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/m1.mp4'));
    await resolveMergedExport('d1', [seg('b'), seg('a')], AUDIO, mergeTo('/cache/m2.mp4'));
    const merge = mergeTo('/cache/m3.mp4');
    await resolveMergedExport('d1', clips, AUDIO, merge);
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it('re-merges when the stored file is gone', async () => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/m1.mp4'));
    mockFile.exists = false;
    const merge = mergeTo('/cache/m2.mp4');
    await resolveMergedExport('d1', clips, AUDIO, merge);
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it('re-merges after narration changes and gives native merge the exact keyed snapshot', async () => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/no-narration.mp4'));
    const take = {
      filename: 'drafts/d1/voiceover/a.caf',
      startMs: 250,
      trimStartMs: 40,
      trimEndMs: 640,
    } as import('@/db/schema').VoiceoverTake;
    mockVoiceover.takes = [take];
    const merge = jest.fn(async (mix: VoiceoverMix) => {
      // A concurrent mute edit must not label these bytes as the newer mix.
      mockVoiceover.voiceoverMuted = true;
      expect(mix.voiceoverMuted).toBe(false);
      return { path: '/cache/with-narration.mp4', durationMs: 2000 };
    });
    await resolveMergedExport('d1', clips, AUDIO, merge);
    expect(merge).toHaveBeenCalledTimes(1);
    expect(mockRow.signature).toBe(
      exportSignature(clips, AUDIO, {
        takes: [take],
        sourceMuted: false,
        voiceoverMuted: false,
      }),
    );
    const newer = mergeTo('/cache/muted.mp4');
    await resolveMergedExport('d1', clips, AUDIO, newer);
    expect(newer).toHaveBeenCalledTimes(1);
  });

  it('never replaces the export while the draft is uploading', async () => {
    mockRow.uploadStatus = 'uploading';
    await expect(
      resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/m1.mp4')),
    ).resolves.toEqual({
      path: '/cache/m1.mp4',
      durationMs: 2000,
    });
    expect(mockFile.from).toBeNull();
    expect(mockRow.signature).toBeNull();
  });

  it('reuses matching burned pixels and rebuilds when the overlay choice changes', async () => {
    const merge = mergeTo('/cache/movie.mp4');
    await resolveMergedExport('d1', clips, AUDIO, merge, '|arrow');
    await resolveMergedExport('d1', clips, AUDIO, merge, '|arrow');
    await resolveMergedExport('d1', clips, AUDIO, merge, '|arrow and captions');
    await resolveMergedExport('d1', clips, AUDIO, merge, '|arrow');
    expect(merge).toHaveBeenCalledTimes(3);
    expect(mockRow.signature).toBe(exportSignature(clips, AUDIO) + '|arrow');
  });

  it('keeps the saved movie and removes output when an overlay edit cancels a returning encoder', async () => {
    await resolveMergedExport('d1', clips, AUDIO, mergeTo('/cache/original.mp4'));
    const abort = new AbortController();
    const merge = async () => {
      abort.abort();
      return { path: '/cache/cancelled.mp4', durationMs: 2000 };
    };
    await expect(
      resolveMergedExport('d1', clips, AUDIO, merge, '|arrow', abort.signal),
    ).rejects.toThrow(/cancel/i);
    expect(mockDelete).toHaveBeenCalledWith('file:///cache/cancelled.mp4');
    expect(mockFile.from).toBe('/cache/original.mp4');
    expect(mockRow.signature).toBe(exportSignature(clips, AUDIO));
  });
});
