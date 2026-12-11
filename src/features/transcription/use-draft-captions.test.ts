import { expect, it, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Segment } from '@/db/schema';
import { env, File } from '@/test-support/expo-fs-node';
import { requestClipTranscripts, requestVoiceoverTranscripts } from './clip-queue';
import { deleteModelsExcept, ensureModel } from './model';
import { MODELS } from './models';
import { generateProjectDescription } from './project-description';
import { useDraftCaptions } from './use-draft-captions';

const mockModel = MODELS[1];
const mockTake = { id: 'take' };
const mockClip = { id: 'clip' } as Segment;
let mockUnsubscribe: (() => void) | undefined;
let mockRefresh: () => void;
let mockFocused = true;
let mockDraft: { id: string; description: string | null; descriptionGenerated?: boolean } | null =
  null;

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
jest.mock('@/core/navigation/focus', () => ({ useScreenFocused: () => mockFocused }));
jest.mock('./project-description', () => ({
  generateProjectDescription: jest.fn(),
}));
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('drizzle-orm/expo-sqlite', () => ({
  useLiveQuery: (query: string) => ({
    data:
      query === 'model'
        ? [{ value: mockModel.id }]
        : query === 'takes'
          ? [mockTake]
          : query === 'settings' && mockDraft
            ? [mockDraft]
            : [],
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

it('only refreshes eligible text in the current visible project, even when the rendered lines are empty', () => {
  const render = (describe = true) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Render with the hook doubles above.
    useDraftCaptions('current', [mockClip], undefined, describe).description;
  try {
    mockDraft = { id: 'previous', description: null };
    expect(render()).toBeUndefined();
    mockDraft = { id: 'current', description: '' };
    expect(render()).toBe('');
    mockDraft.description = null;
    mockFocused = false;
    expect(render()).toBeNull();
    mockFocused = true;
    render(false);
    expect(generateProjectDescription).not.toHaveBeenCalled();
    render();
    expect(generateProjectDescription).toHaveBeenCalledTimes(1);
    expect(generateProjectDescription).toHaveBeenCalledWith('current');
    mockDraft.description = 'Existing extract';
    mockDraft.descriptionGenerated = true;
    render();
    expect(generateProjectDescription).toHaveBeenCalledTimes(2);
  } finally {
    mockUnsubscribe?.();
    mockFocused = true;
    mockDraft = null;
  }
});
