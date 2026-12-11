import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { VoiceoverTake } from '@/db/schema';

import { getVoiceoverTake, saveVoiceoverTranscript } from '@/db/voiceovers';
import { clearClipQueue, requestVoiceoverTranscripts, setVoiceoverQueuePaused } from './clip-queue';
import { MODELS } from './models';
import { generateProjectDescription } from './project-description';
import { transcribeWords } from './whisper';

jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => {} },
}));
jest.mock('@/db/clip-transcripts', () => ({}));
jest.mock('@/db/drafts', () => ({}));
jest.mock('@/db/voiceovers', () => ({
  getVoiceoverTake: jest.fn(),
  saveVoiceoverTranscript: jest.fn(),
}));
jest.mock('@/utils/file-store', () => ({ absolutize: (path: string) => 'file:///' + path }));
jest.mock('./model', () => ({ isModelReady: () => true }));
jest.mock('./project-description', () => ({ generateProjectDescription: jest.fn() }));
jest.mock('./whisper', () => ({
  transcribeWords: jest.fn(),
  releaseWhisper: jest.fn(async () => {}),
}));

const take = { id: 'take', draftId: 'draft', filename: 'narration.caf' } as VoiceoverTake;
const model = MODELS[0];
const words = [{ text: 'hello', t0: 10, t1: 40 }];
const tick = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getVoiceoverTake).mockResolvedValue(take);
  jest.mocked(transcribeWords).mockResolvedValue(words);
  jest.mocked(saveVoiceoverTranscript).mockResolvedValue();
});
afterEach(async () => {
  await clearClipQueue();
  setVoiceoverQueuePaused(false);
});

it('transcribes the immutable CAF once after recording releases the worker', async () => {
  setVoiceoverQueuePaused(true);
  requestVoiceoverTranscripts([take], model);
  requestVoiceoverTranscripts([take], model);
  expect(transcribeWords).not.toHaveBeenCalled();
  setVoiceoverQueuePaused(false);
  await tick();
  expect(transcribeWords).toHaveBeenCalledTimes(1);
  expect(transcribeWords).toHaveBeenCalledWith('file:///narration.caf', model, expect.anything());
  expect(saveVoiceoverTranscript).toHaveBeenCalledWith('take', model.id, 'narration.caf', words);
  expect(generateProjectDescription).toHaveBeenCalledWith('draft');
});

it('updates the project once after a batch, including when its last take is already transcribed', async () => {
  const cached = {
    ...take,
    id: 'cached',
    transcriptModel: model.id,
    transcriptStatus: 'done' as const,
    transcriptWords: JSON.stringify(words),
  };
  jest.mocked(getVoiceoverTake).mockResolvedValueOnce(take).mockResolvedValueOnce(cached);
  requestVoiceoverTranscripts([take, cached], model);
  await tick();
  expect(transcribeWords).toHaveBeenCalledTimes(1);
  expect(generateProjectDescription).toHaveBeenCalledTimes(1);
  expect(generateProjectDescription).toHaveBeenCalledWith(take.draftId);
});

it('abandons partial inference on capture and discards a take removed before resume', async () => {
  let complete: () => void = () => {
    throw new Error('inference did not start');
  };
  jest.mocked(transcribeWords).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = () => resolve(words);
      }),
  );
  requestVoiceoverTranscripts([take], model);
  await tick();
  setVoiceoverQueuePaused(true);
  complete();
  await tick();
  jest.mocked(getVoiceoverTake).mockResolvedValue(null);
  setVoiceoverQueuePaused(false);
  await tick();
  expect(transcribeWords).toHaveBeenCalledTimes(1);
  expect(saveVoiceoverTranscript).not.toHaveBeenCalled();
});

it("keeps a take's words from another model instead of transcribing it again", async () => {
  jest.mocked(getVoiceoverTake).mockResolvedValue({
    ...take,
    transcriptModel: MODELS[1].id,
    transcriptStatus: 'done',
    transcriptWords: JSON.stringify(words),
  });
  requestVoiceoverTranscripts([take], model);
  await tick();
  expect(transcribeWords).not.toHaveBeenCalled();
  expect(saveVoiceoverTranscript).not.toHaveBeenCalled();
});

it('distinguishes successful silence from failed recognition', async () => {
  jest.mocked(transcribeWords).mockResolvedValueOnce([]);
  requestVoiceoverTranscripts([take], model);
  await tick();
  expect(saveVoiceoverTranscript).toHaveBeenLastCalledWith('take', model.id, 'narration.caf', []);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    jest.mocked(transcribeWords).mockRejectedValue(new Error('cannot decode'));
    requestVoiceoverTranscripts([take], model);
    await tick();
    expect(saveVoiceoverTranscript).toHaveBeenLastCalledWith(
      'take',
      model.id,
      'narration.caf',
      null,
    );
  } finally {
    warn.mockRestore();
  }
});
