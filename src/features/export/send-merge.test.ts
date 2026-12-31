import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { TranscriptLine } from '@/core/types/transcription';
import type { Segment } from '@/db/schema';

// The draft row's saved-export columns and its `export.mp4` in memory; the merge itself stubbed.
const mockRow: { signature: string | null; durationMs: number | null; failClear: boolean } = {
  signature: null,
  durationMs: null,
  failClear: false,
};
const mockFile: { exists: boolean; from: string | null } = { exists: false, from: null };
const mockProbe = jest.fn(async (_uri: string) => ({ video: { fps: 30 } }));
jest.mock('@mieweb/pulse-editor', () => ({ probe: (uri: string) => mockProbe(uri) }), {
  virtual: true,
});
const mockSegments: { list: Segment[] } = { list: [] };

const mockVoiceover = {
  takes: [] as import('@/db/schema').VoiceoverTake[],
  sourceMuted: false,
  voiceoverMuted: false,
};
jest.mock('@/db/voiceovers', () => ({
  getVoiceover: async () => ({ ...mockVoiceover }),
  voiceoverSettingsQuery: async () => [],
}));

const mockCaptions = { burn: false, off: false, lines: [] as TranscriptLine[] };
jest.mock('@/db/callouts', () => ({ getBurnCaptions: () => mockCaptions.burn }));
jest.mock('@/db/captions', () => ({ isCaptionsOff: async () => mockCaptions.off }));
jest.mock('@/features/transcription/draft-captions', () => ({
  getDraftCaptions: async () => ({ lines: mockCaptions.lines, y: 0.68 }),
}));
jest.mock('@/db/drafts', () => ({
  segmentsForDraft: async () => mockSegments.list,
  getMergedExport: async () => ({ signature: mockRow.signature, durationMs: mockRow.durationMs }),
  setMergedExport: async (_id: string, m: { signature: string; durationMs: number } | null) => {
    if (m === null && mockRow.failClear) throw new Error('disk I/O error');
    mockRow.signature = m?.signature ?? null;
    mockRow.durationMs = m?.durationMs ?? null;
  },
  getDraftUploadStatus: async () => null,
}));
jest.mock('@/utils/file-store', () => ({
  absolutize: (p: string) => `file:///docs/${p}`,
  exportRelPath: (id: string) => `drafts/${id}/export.mp4`,
  exportFileExists: () => mockFile.exists,
  toFileUri: (p: string) => 'file://' + p,
  deleteQuietly: jest.fn(),
  persistExportFile: async (id: string, from: string) => {
    mockFile.exists = true;
    mockFile.from = from;
    return `file:///docs/drafts/${id}/export.mp4`;
  },
}));
jest.mock('@/features/recorder/recorder-format', () => ({ getRecorderFormat: async () => ({}) }));
jest.mock('./editor-merge', () => ({
  exportAudio: () => ({ sampleRate: 48000, channels: 1 }),
  mergeWithEditor: jest.fn(async () => ({ path: '/cache/m.mp4', durationMs: 1500 })),
}));

/* eslint-disable import/first -- the mocks above must be registered before these load */
import { mergeWithEditor } from './editor-merge';
import { mergeForSend, renderSavedCut } from './send-merge';
/* eslint-enable import/first */

const seg = (id: string, over: Partial<Segment> = {}): Segment =>
  ({
    id,
    originalFilename: `${id}.mp4`,
    editedFilename: null,
    durationMs: 1000,
    ...over,
  }) as Segment;

beforeEach(() => {
  Object.assign(mockVoiceover, { takes: [], sourceMuted: false, voiceoverMuted: false });
  Object.assign(mockRow, { signature: null, durationMs: null, failClear: false });
  Object.assign(mockFile, { exists: false, from: null });
  Object.assign(mockCaptions, { burn: false, off: false, lines: [] });
  jest.mocked(mergeWithEditor).mockClear();
});

describe('mergeForSend', () => {
  it('merges, saves the export and returns its length', async () => {
    mockSegments.list = [seg('a'), seg('b')];
    await expect(mergeForSend('d1')).resolves.toEqual({ durationMs: 1500 });
    expect(mockFile.from).toBe('/cache/m.mp4');
    // Sent again with the same clips: the saved export, no merge.
    await expect(mergeForSend('d1')).resolves.toEqual({ durationMs: 1500 });
    expect(mergeWithEditor).toHaveBeenCalledTimes(1);
  });

  it('renders the title card from the reusable finished cut and honors closing the picker', async () => {
    mockSegments.list = [seg('a')];
    const progress = jest.fn();
    const first = new AbortController();
    first.abort();
    await expect(renderSavedCut('d1', first.signal, progress)).rejects.toThrow('Export cancelled');
    expect(mockFile.exists).toBe(false);
    const second = new AbortController();
    await expect(renderSavedCut('d1', second.signal, progress)).resolves.toEqual({
      path: 'file:///docs/drafts/d1/export.mp4',
      durationMs: 1500,
    });
    expect(jest.mocked(mergeWithEditor).mock.calls.at(-1)?.slice(2, 4)).toEqual([
      second.signal,
      progress,
    ]);
    await mergeForSend('d1');
    expect(mergeWithEditor).toHaveBeenCalledTimes(2);
  });

  it('includes saved track mutes in a Send and invalidates the earlier export', async () => {
    mockSegments.list = [seg('a')];
    await mergeForSend('d1');
    mockVoiceover.sourceMuted = true;
    await mergeForSend('d1');
    expect(mergeWithEditor).toHaveBeenCalledTimes(2);
    expect(jest.mocked(mergeWithEditor).mock.calls[1]?.[4]).toMatchObject({
      sourceMuted: true,
      voiceoverMuted: false,
      takes: [],
    });
  });

  it('fails when the new cut could not be saved over an earlier cut’s export', async () => {
    mockSegments.list = [seg('a'), seg('b')];
    jest
      .mocked(mergeWithEditor)
      .mockResolvedValueOnce({ path: '/cache/old.mp4', durationMs: 2000 });
    await mergeForSend('d1');
    // An edit, then a Send whose save fails: export.mp4 still holds the earlier cut.
    mockSegments.list = [seg('a', { editedFilename: 'a.edited.1.mp4' }), seg('b')];
    mockRow.failClear = true;
    await expect(mergeForSend('d1')).rejects.toThrow(/couldn't be saved/);
    expect(mockFile.from).toBe('/cache/old.mp4');
  });

  it('includes a visible callout even when Send starts outside the editor', async () => {
    const item = { id: 'tip', type: 'circle', startMs: 250, endMs: 750, x: 0.3, y: 0.7 };
    mockSegments.list = [seg('a')];
    await mergeForSend('d1');
    mockSegments.list = [seg('a', { callouts: JSON.stringify([item]) })];
    await mergeForSend('d1');
    expect(mergeWithEditor).toHaveBeenCalledTimes(2);
    expect(jest.mocked(mergeWithEditor).mock.calls[1]?.[5]).toMatchObject({
      callouts: [expect.objectContaining(item)],
      lines: [],
    });
  });

  it('exports a held-frame callout at its real-time offset after the motion changes speed', async () => {
    mockSegments.list = [
      seg('held', {
        durationMs: 3000,
        editState: JSON.stringify({ startMs: 0, endMs: 3000, speed: 2, rotation: 0 }),
        holdEndMs: 4000,
        callouts: JSON.stringify([
          {
            id: 'target',
            type: 'arrow',
            x: 0.3,
            y: 0.6,
            startMs: 5000,
            endMs: 6000,
            holdAtMs: 3000,
          },
        ]),
      }),
    ];
    await mergeForSend('d1');
    expect(jest.mocked(mergeWithEditor).mock.calls[0]?.[5]?.callouts).toMatchObject([
      { id: 'target', startMs: 3500, endMs: 4500 },
    ]);
  });

  it('probes a migrated trimmed callout once on a cold Send and renders the native source frame', async () => {
    mockSegments.list = [
      seg('legacy-rate', {
        durationMs: 5000,
        editState: JSON.stringify({ startMs: 1015, endMs: 4000, speed: 1, rotation: 0 }),
        callouts: JSON.stringify([
          { id: 'old', type: 'arrow', x: 0.5, y: 0.5, startMs: 1035, endMs: 1635 },
        ]),
      }),
    ];
    await mergeForSend('d1');
    expect(jest.mocked(mergeWithEditor).mock.calls[0]?.[5]?.callouts[0]).toMatchObject({
      startMs: 35,
      endMs: 635,
    });
    await mergeForSend('d1');
    expect(mockProbe.mock.calls.filter(([uri]) => uri.endsWith('/legacy-rate.mp4'))).toHaveLength(
      1,
    );
    expect(mergeWithEditor).toHaveBeenCalledTimes(1);
  });

  it('burns the complete caption snapshot and rebuilds when the published text changes', async () => {
    mockSegments.list = [seg('a')];
    mockCaptions.burn = true;
    mockCaptions.lines = [{ text: 'Save', t0: 10, t1: 50 }];
    await mergeForSend('d1');
    expect(jest.mocked(mergeWithEditor).mock.calls[0]?.[5]).toMatchObject({
      lines: mockCaptions.lines,
      captionY: 0.68,
    });

    mockCaptions.lines = [{ text: 'Bookmark', t0: 10, t1: 50 }];
    await mergeForSend('d1');
    expect(mergeWithEditor).toHaveBeenCalledTimes(2);
  });

  it('asks for captions when they must be burned, and honors a draft with captions off', async () => {
    mockSegments.list = [seg('a')];
    mockCaptions.burn = true;
    await expect(mergeForSend('d1')).rejects.toThrow(/turn caption burn-in off/);
    expect(mergeWithEditor).not.toHaveBeenCalled();

    mockCaptions.off = true;
    await mergeForSend('d1');
    expect(jest.mocked(mergeWithEditor).mock.calls[0]?.[5]).toMatchObject({ lines: [], key: '' });
  });
});
