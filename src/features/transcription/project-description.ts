import { Platform } from 'react-native';

import { db } from '@/db/client';
import { clipWordsOf, draftClipTranscriptsQuery, type ClipWords } from '@/db/clip-transcripts';
import { fillDraftDescription, segmentsForDraft } from '@/db/drafts';
import { selectedModelQuery } from '@/db/settings';
import { voiceoverSettingsQuery, voiceoverTakesQuery } from '@/db/voiceovers';
import { codePointLength, cutToFit } from '@/utils/display-text';

import { composeCaptions, type CaptionLine, type Composed } from './compose';
import { endsSentence, joinWords, wordGap } from './group-lines';
import { resolveSelectedModel } from './models';

const MAX_CHARACTERS = 180;
const NO_CLIP_WORDS: ReadonlyMap<string, ClipWords> = new Map();
const GREETING =
  /^(?:(?:hi|hello|hey)(?: (?:there|everyone|everybody|folks|team|guys))?|welcome back|thanks for (?:watching|listening))[.!,…]*$/i;
const COMMON_WORDS = new Set(
  'about and are but can for from have here just like now our that the their there then this with you your'.split(
    ' ',
  ),
);

/** A representative sentence mentions subjects that recur elsewhere in the recording.
 * Count each term at most once per sentence. For scripts without word spaces, adjacent
 * character pairs can recur even when the complete phrase is different. */
function representativeSentence(sentences: string[]): number {
  if (sentences.length === 1) return 0;
  const counts = new Map<string, number>();
  const terms = sentences.map((sentence) => {
    const unique = new Set<string>();
    for (const word of sentence
      .toLowerCase()
      .normalize()
      .match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
      if (!wordGap(word, word)) {
        const chars = [...word];
        for (let i = 1; i < chars.length; i++) unique.add(chars[i - 1] + chars[i]);
      } else if (word.length >= 3 && !COMMON_WORDS.has(word)) {
        unique.add(word);
      }
    }
    for (const term of unique) counts.set(term, (counts.get(term) ?? 0) + 1);
    return unique;
  });
  let best = 0;
  let bestScore = -1;
  for (const [i, words] of terms.entries()) {
    if (GREETING.test(sentences[i])) continue;
    let overlap = 0;
    for (const word of words) overlap += Math.log(counts.get(word)!);
    // Normalize for length and favor the earlier sentence on ties.
    const score = overlap / Math.max(3, Math.sqrt(words.size));
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/** Extract one or two sentences in the speaker's own words. Caption line breaks are for the
 * video overlay, so rejoin them before deciding how much speech fits in a project description. */
function excerpt(lines: CaptionLine[]): string | null {
  const sentences: string[] = [];
  let parts: CaptionLine[] = [];
  function finishSentence() {
    const sentence = joinWords(parts).replace(/\s+/g, ' ');
    if (/[\p{L}\p{N}]/u.test(sentence)) sentences.push(sentence);
    parts = [];
  }
  for (const line of lines) {
    if (parts.length && parts[0].clipId !== line.clipId) finishSentence();
    parts.push(line);
    if (endsSentence(line.text)) finishSentence();
  }
  finishSentence();
  if (!sentences.length) return null;

  const start = representativeSentence(sentences);
  const first = sentences[start];
  const next = sentences[start + 1];
  if (next && endsSentence(first) && !GREETING.test(next)) {
    const both = joinWords([{ text: first }, { text: next }]);
    if (codePointLength(both) <= MAX_CHARACTERS) return both;
  }
  if (codePointLength(first) <= MAX_CHARACTERS) return first;
  const cut = cutToFit(first, (text) => codePointLength(text) < MAX_CHARACTERS);
  // Cut a spaced script at the last complete word. A long unspaced passage still fits at a
  // grapheme boundary, including emoji and combining accents.
  const after = first.charAt(cut.length);
  const end = /\S/u.test(after) && wordGap(cut, after) ? cut.replace(/\s+\S*$/u, '') : cut;
  return end.trimEnd() + '…';
}

/** An empty array is known silence. A missing or failed transcript keeps the previous text. */
function completeLines(composed: Composed): CaptionLine[] | null {
  return composed.missing.length || composed.failed.length ? null : composed.lines;
}

/** The recognition worker and screens can see different stages of an edit. Read the saved
 * timeline, mix, selected model and words together before updating the project's description. */
export function generateProjectDescription(draftId: string): boolean {
  return db.transaction(() => {
    const draft = voiceoverSettingsQuery(draftId).get();
    if (
      !draft ||
      draft.uploadStatus === 'uploading' ||
      (draft.description !== null && !draft.descriptionGenerated)
    )
      return false;
    if (draft.sourceAudioMuted && draft.voiceoverMuted) return fillDraftDescription(draftId, null);
    const segments = segmentsForDraft(draftId).all();
    if (!segments.length) return fillDraftDescription(draftId, null);
    const model = resolveSelectedModel(selectedModelQuery.get()?.value, Platform.OS);
    const takes = voiceoverTakesQuery(draftId).all();
    const mix = { takes, modelId: model?.id ?? null, voiceoverLayout: draft.voiceoverLayout };
    let lines: CaptionLine[] | null = [];
    // Narration takes precedence. Avoid loading and decoding every clip's words unless
    // the complete narration track has no surviving speech.
    if (takes.length && !draft.voiceoverMuted) {
      lines = completeLines(
        composeCaptions(segments, NO_CLIP_WORDS, undefined, {
          ...mix,
          sourceMuted: true,
          voiceoverMuted: false,
        }),
      );
    }
    if (lines?.length === 0 && !draft.sourceAudioMuted) {
      const clips = model
        ? clipWordsOf(draftClipTranscriptsQuery(draftId, model.id).all())
        : NO_CLIP_WORDS;
      lines = completeLines(
        composeCaptions(segments, clips, undefined, {
          ...mix,
          sourceMuted: false,
          voiceoverMuted: true,
        }),
      );
    }
    return lines !== null && fillDraftDescription(draftId, excerpt(lines));
  });
}
