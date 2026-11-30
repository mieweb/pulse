import { expect, it, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Segment } from '@/db/schema';
import { env, File } from '@/test-support/expo-fs-node';
import { requestClipTranscripts, requestVoiceoverTranscripts } from './clip-queue';
import { deleteModelsExcept, ensureModel } from './model';
import { MODELS } from './models';
import { useDraftCaptions } from './use-draft-captions';

const mockModel = MODELS[1];
const mockTake = { id: 'take' };
const mockClip = { id: 'clip' } as Segment;
let mockUnsubscribe: (() => void) | undefined;
let mockRefresh: () => void;

jest.mock('react', () => ({
  useEffect: (effect: () => void) => effect(),
  useEffectEvent: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useState: (value: unknown) => [value, () => {}],
  useSyncExternalStore: (
    subscribe: (notify: () => void) => () => void,
    snapshot: () => boolean,
  ) => {
    const ready = snapshot();
    mockUnsubscribe?.();
    mockUnsubscribe = subscribe(() => {
      if (snapshot() !== ready) mockRefresh();
    });
    return ready;
  },
}));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('drizzle-orm/expo-sqlite', () => ({
  useLiveQuery: (query: string) => ({
    data: query === 'model' ? [{ value: mockModel.id }] : query === 'takes' ? [mockTake] : [],
  }),
}));
jest.mock('@/db/settings', () => ({ selectedModelQuery: 'model' }));
jest.mock('@/db/voiceovers', () => ({
  voiceoverTakesQuery: () => 'takes',
  voiceoverSettingsQuery: () => 'settings',
}));
jest.mock('@/db/clip-transcripts', () => ({
  draftClipTranscriptsQuery: () => 'clips',
  clipWordsOf: () => new Map(),
}));
jest.mock('@/db/transcripts', () => ({ adoptMergedCaptionEdit: async () => {} }));
jest.mock('./compose', () => ({
  composeCaptions: () => ({ missing: ['clip'], lines: [], failed: [] }),
}));
jest.mock('./clip-queue', () => ({
  requestClipTranscripts: jest.fn(),
  requestVoiceoverTranscripts: jest.fn(),
}));
jest.mock('./transcription-status', () => ({ useTranscriptionStatus: () => ({ kind: 'idle' }) }));
jest.mock('./model-manager', () => ({ downloadModel: jest.fn() }));

it('queues saved speech in an open editor when its selected model finishes downloading', async () => {
  env.docDir = mkdtempSync(join(tmpdir(), 'pulse-speech-model-'));
  const model = { ...mockModel, bytes: 1 };
  Object.assign(File, {
    createDownloadTask: (_url: string, target: File) => ({
      downloadAsync: async () => target.write('x'),
    }),
  });
  const states: boolean[] = [];
  // eslint-disable-next-line react-hooks/rules-of-hooks -- The external-store double re-renders this mounted hook.
  mockRefresh = () => states.push(useDraftCaptions('draft', [mockClip]).modelReady);
  try {
    mockRefresh();
    expect(states).toEqual([false]);
    expect(requestClipTranscripts).not.toHaveBeenCalled();
    expect(requestVoiceoverTranscripts).not.toHaveBeenCalled();

    await ensureModel(model);
    expect(states).toEqual([false, true]);
    expect(requestClipTranscripts).toHaveBeenCalledWith([mockClip], mockModel);
    expect(requestVoiceoverTranscripts).toHaveBeenCalledWith([mockTake], mockModel);

    deleteModelsExcept(null);
    expect(states).toEqual([false, true, false]);
    expect(requestVoiceoverTranscripts).toHaveBeenCalledTimes(1);
  } finally {
    mockUnsubscribe?.();
    Reflect.deleteProperty(File, 'createDownloadTask');
    rmSync(env.docDir, { recursive: true, force: true });
  }
});
