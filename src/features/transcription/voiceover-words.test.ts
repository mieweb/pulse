import { describe, expect, it } from '@jest/globals';
import type { VoiceoverTake } from '@/db/schema';

import { needsVoiceoverTranscript, voiceoverWords } from './voiceover-words';

// A take imported from an iPhone keeps the words of the model that phone ran; this phone has
// another one selected.
const IPHONE_MODEL = 'parakeet-tdt-0.6b-v3-q4_0';
const SELECTED = 'small-q5_1';
const words = [{ text: 'March.', t0: 10, t1: 60 }];

function take(transcript: Partial<VoiceoverTake>): VoiceoverTake {
  return {
    id: 'take',
    draftId: 'draft',
    filename: 'narration.caf',
    transcriptModel: null,
    transcriptStatus: null,
    transcriptWords: null,
    captionEdit: null,
    ...transcript,
  } as VoiceoverTake;
}

describe('a take with words from another model', () => {
  const imported = take({
    transcriptModel: IPHONE_MODEL,
    transcriptStatus: 'done',
    transcriptWords: JSON.stringify(words),
  });

  it('shows those words', () => {
    expect(voiceoverWords(imported, SELECTED)).toEqual({ words, edited: false, failed: false });
  });

  it('is not transcribed again', () => {
    expect(needsVoiceoverTranscript(imported, SELECTED)).toBe(false);
  });
});

it("keeps another model's silence as silence", () => {
  const silent = take({
    transcriptModel: IPHONE_MODEL,
    transcriptStatus: 'done',
    transcriptWords: '[]',
  });
  expect(voiceoverWords(silent, SELECTED)).toEqual({ words: [], edited: false, failed: false });
  expect(needsVoiceoverTranscript(silent, SELECTED)).toBe(false);
});

it("retries another model's failure with the selected model", () => {
  const failed = take({ transcriptModel: IPHONE_MODEL, transcriptStatus: 'error' });
  expect(voiceoverWords(failed, SELECTED)).toBeNull();
  expect(needsVoiceoverTranscript(failed, SELECTED)).toBe(true);
});

it("shows the selected model's failure as failed, without retrying it", () => {
  const failed = take({ transcriptModel: SELECTED, transcriptStatus: 'error' });
  expect(voiceoverWords(failed, SELECTED)).toEqual({ words: [], edited: false, failed: true });
  expect(needsVoiceoverTranscript(failed, SELECTED)).toBe(false);
});

it('transcribes a take that has never been recognised', () => {
  const fresh = take({});
  expect(voiceoverWords(fresh, SELECTED)).toBeNull();
  expect(needsVoiceoverTranscript(fresh, SELECTED)).toBe(true);
});
