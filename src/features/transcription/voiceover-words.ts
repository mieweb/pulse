import type { VoiceoverTake } from '@/db/schema';
import type { CaptionWord } from './caption-edits';

export function isNarrationWordList(value: unknown): value is CaptionWord[] {
  return (
    Array.isArray(value) &&
    value.every(
      (word) =>
        word &&
        typeof word.text === 'string' &&
        Number.isFinite(word.t0) &&
        Number.isFinite(word.t1) &&
        word.t0 >= 0 &&
        word.t1 >= word.t0,
    )
  );
}

/**
 * Null means this source still needs recognition. A successful empty list means silence.
 *
 * A take is recognised once. Its words stay when the selected model is another one: a take holds
 * one transcript, so running the new model would replace them, and a take imported from another
 * phone (a `.pulse`) may come with words from a model this platform doesn't run, or from a file
 * it decodes differently. Clips keep a transcript per model (`clip_transcripts`), so theirs
 * follow the selected model.
 */
function voiceoverModelWords(take: VoiceoverTake, modelId: string | null): CaptionWord[] | null {
  if (!modelId || !take.transcriptModel || take.transcriptStatus !== 'done') return null;
  try {
    const words: unknown = JSON.parse(take.transcriptWords ?? 'null');
    return isNarrationWordList(words) ? words : null;
  } catch {
    return null;
  }
}

export function needsVoiceoverTranscript(take: VoiceoverTake, modelId: string): boolean {
  if (take.transcriptModel === modelId && take.transcriptStatus === 'error') return false;
  return voiceoverModelWords(take, modelId) === null;
}

/** Edits belong to the immutable source and take precedence over switching the model. */
export function voiceoverWords(
  take: VoiceoverTake,
  modelId: string | null,
): { words: CaptionWord[]; edited: boolean; failed: boolean } | null {
  if (take.captionEdit) {
    try {
      const edit = JSON.parse(take.captionEdit);
      if (edit?.file === take.filename && isNarrationWordList(edit.words))
        return { words: edit.words, edited: true, failed: false };
    } catch {
      // Keep the stored edit for recovery; display the valid source transcript.
    }
  }
  if (modelId && take.transcriptModel === modelId && take.transcriptStatus === 'error') {
    return { words: [], edited: false, failed: true };
  }
  const words = voiceoverModelWords(take, modelId);
  return words === null ? null : { words, edited: false, failed: false };
}
