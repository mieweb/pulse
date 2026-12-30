import { beforeEach, expect, it, jest } from '@jest/globals';

import type { ClipTranscript } from '@/db/schema';
import { applyProjectCut, createProjectCut, readProjectCutSource } from '@/db/project-cut';
import { getSetting } from '@/db/settings';
import { isAiEditingEnabled } from './enabled';
import { runProjectCut } from './run-project-cut';

jest.mock('@/db/client', () => ({}));
jest.mock('@/db/project-cut', () => ({
  applyProjectCut: jest.fn(),
  createProjectCut: jest.fn(),
  readProjectCutSource: jest.fn(),
}));
jest.mock('@/db/settings', () => ({ getSetting: jest.fn() }));
jest.mock('./enabled', () => ({ isAiEditingEnabled: jest.fn() }));

type Snapshot = ReturnType<typeof readProjectCutSource>;
const beat: Snapshot['segments'][number] = {
  draftId: 'src',
  order: 0,
  addedAt: 1,
  label: null,
  title: null,
  isHook: null,
  sourceDraftId: null,
  sourceSegmentId: null,
  thumbnail: null,
  voiceoverLineage: null,
  id: 'clip',
  originalFilename: 'video.mp4',
  stillImage: null,
  stabilizationSource: null,
  stabilization: null,
  holdEndMs: null,
  durationMs: 10000,
  editedDurationMs: null,
  editState: null,
  captionEdit: null,
  callouts: null,
  editedFilename: null,
};
function transcript(model: string, time: number, createdAt: number): ClipTranscript {
  return {
    segmentId: beat.id,
    model,
    file: beat.originalFilename,
    status: 'done',
    words: JSON.stringify([{ text: 'marker', t0: time, t1: time + 20 }]),
    createdAt,
  };
}
function snapshot(transcripts: ClipTranscript[], segments: Snapshot['segments'] = [beat]) {
  jest.mocked(readProjectCutSource).mockReturnValue({
    draft: {
      name: 'Screen',
      voiceoverLayout: null,
      sourceAudioMuted: false,
      voiceoverMuted: false,
    } as Snapshot['draft'],
    segments,
    takes: [],
    transcripts,
    signature: 'original',
  });
}
const secondBeat = { ...beat, id: 'clip-2', order: 1, originalFilename: 'second.mp4' };
function snapshotTwoBeats(words: string | null, captionEdit: string | null = null) {
  const first = transcript('local', 100, 1);
  snapshot(
    [first, { ...first, segmentId: secondBeat.id, file: secondBeat.originalFilename, words }],
    [beat, { ...secondBeat, captionEdit }],
  );
}

const cue = { mode: 'cue', cue: 'marker', beforeMs: 100, afterMs: 100 } as const;
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(isAiEditingEnabled).mockReturnValue(true);
  jest
    .mocked(createProjectCut)
    .mockResolvedValue({ draftId: 'new', clipCount: 1, durationMs: 200 });
});

it('uses eligible saved words from the selected model and falls back to the newest matching file', async () => {
  snapshot([
    transcript('old', 100, 1),
    transcript('new', 300, 9),
    { ...transcript('stale', 200, 10), file: 'earlier-file.mp4' },
    { ...transcript('failed', 500, 11), status: 'error', words: null },
  ]);
  for (const [model, startMs] of [
    ['old', 1000],
    ['uninstalled', 3000],
  ] as const) {
    jest.mocked(getSetting).mockResolvedValue(model);
    await runProjectCut('src', () => {}, new AbortController().signal, cue, 'copy');
    expect(createProjectCut).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'cue',
        expectedSourceSignature: 'original',
        windows: [{ startMs, endMs: startMs + 200 }],
      }),
    );
  }
});

it.each([null, 'null', '{', '{}'])(
  'requests regeneration before either save when another audible beat has unreadable captions (%p)',
  async (words) => {
    snapshotTwoBeats(words);
    for (const destination of ['current', 'copy'] as const) {
      await expect(
        runProjectCut('src', () => {}, new AbortController().signal, cue, destination),
      ).rejects.toThrow(/generate.*captions/i);
    }
    expect(applyProjectCut).not.toHaveBeenCalled();
    expect(createProjectCut).not.toHaveBeenCalled();
  },
);

it('accepts a genuine empty word list as silence next to an audible cue', async () => {
  snapshotTwoBeats('[]');
  await runProjectCut('src', () => {}, new AbortController().signal, cue, 'copy');
  expect(createProjectCut).toHaveBeenCalledWith(
    expect.objectContaining({ windows: [{ startMs: 1000, endMs: 1200 }] }),
  );
});

it('uses a caption correction for an unreadable transcript only when it matches the playing file', async () => {
  const words = [{ text: 'marker', t0: 200, t1: 220 }];
  snapshotTwoBeats('{', JSON.stringify({ file: beat.originalFilename, words }));
  await expect(
    runProjectCut('src', () => {}, new AbortController().signal, cue, 'copy'),
  ).rejects.toThrow(/generate.*captions/i);
  expect(createProjectCut).not.toHaveBeenCalled();

  snapshotTwoBeats('{', JSON.stringify({ file: secondBeat.originalFilename, words }));
  await runProjectCut('src', () => {}, new AbortController().signal, cue, 'copy');
  expect(createProjectCut).toHaveBeenCalledWith(
    expect.objectContaining({
      windows: [
        { startMs: 1000, endMs: 1200 },
        { startMs: 12000, endMs: 12200 },
      ],
    }),
  );
});

it('applies the planned windows to the active draft without creating a copy', async () => {
  snapshot([transcript('local', 100, 1)]);
  jest.mocked(applyProjectCut).mockResolvedValue({ draftId: 'src', clipCount: 1, durationMs: 200 });
  const result = await runProjectCut('src', () => {}, new AbortController().signal, cue, 'current');
  expect(result).toMatchObject({ draftId: 'src', matchCount: 1 });
  expect(applyProjectCut).toHaveBeenCalledWith(
    expect.objectContaining({
      sourceDraftId: 'src',
      expectedSourceSignature: 'original',
      windows: [{ startMs: 1000, endMs: 1200 }],
    }),
  );
  expect(createProjectCut).not.toHaveBeenCalled();
});

it('refuses disabled and cancelled requests before reading project media or creating a draft', async () => {
  const controller = new AbortController();
  jest.mocked(isAiEditingEnabled).mockReturnValue(false);
  await expect(runProjectCut('src', () => {}, controller.signal, cue, 'current')).rejects.toThrow(
    'unavailable',
  );
  jest.mocked(isAiEditingEnabled).mockReturnValue(true);
  controller.abort();
  await expect(
    runProjectCut('src', () => {}, controller.signal, { mode: 'narration' }, 'current'),
  ).rejects.toThrow('cancelled');
  expect(readProjectCutSource).not.toHaveBeenCalled();
  expect(applyProjectCut).not.toHaveBeenCalled();
  expect(createProjectCut).not.toHaveBeenCalled();
});
