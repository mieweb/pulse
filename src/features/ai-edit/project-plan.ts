import { projectEditLayout } from '@/core/media/voiceover-layout';
import { audibleVoiceoverParts, placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import type { TranscriptWord } from '@/core/types/transcription';
import type { ClipWords } from '@/db/clip-transcripts';
import type { Segment, VoiceoverTake } from '@/db/schema';
import {
  clipSpans,
  clipWords,
  voiceoverSpan,
  voiceoverWords,
  type ClipSpan,
} from '@/features/transcription/compose';
import { normalizeFillerText } from '@/features/transcription/speech-cleanup';
import { clipRender, effMs } from '@/utils/segment-window';

export const DEFAULT_CUE_WORD = 'beep';
export const DEFAULT_CUE_BEFORE_MS = 10;
export const DEFAULT_CUE_AFTER_MS = 100;

export type ProjectCutOptions =
  { mode: 'narration' } | { mode: 'cue'; cue?: string; beforeMs?: number; afterMs?: number };

export type ProjectEditSource = {
  segments: readonly Segment[];
  takes: readonly VoiceoverTake[];
  transcripts: ReadonlyMap<string, ClipWords>;
  sourceMuted: boolean;
  voiceoverMuted: boolean;
  voiceoverLayout?: string | null;
};

export type ProjectEditWindow = { startMs: number; endMs: number };
export type ProjectEditPlan = {
  windows: ProjectEditWindow[];
  /** Audible takes or matching transcript word occurrences, before combining overlapping windows. */
  matchCount: number;
  durationMs: number;
  sourceDurationMs: number;
};

function joinWindows(windows: ProjectEditWindow[]): ProjectEditWindow[] {
  const joined: ProjectEditWindow[] = [];
  for (const window of windows.sort((a, b) => a.startMs - b.startMs)) {
    const previous = joined.at(-1);
    if (previous && window.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, window.endMs);
    } else {
      joined.push(window);
    }
  }
  return joined;
}

/** Cue centers use the midpoint of real, file-timed words. No timestamps are inferred from text. */
function cueSettings(options: Extract<ProjectCutOptions, { mode: 'cue' }>) {
  const word = normalizeFillerText(options.cue ?? DEFAULT_CUE_WORD);
  if (!word || /\s/u.test(word)) throw new Error('Enter one spoken cue word, such as “beep”.');
  const beforeMs = options.beforeMs ?? DEFAULT_CUE_BEFORE_MS;
  const afterMs = options.afterMs ?? DEFAULT_CUE_AFTER_MS;
  if (
    ![beforeMs, afterMs].every((ms) => Number.isFinite(ms) && ms >= 0) ||
    beforeMs + afterMs <= 0
  ) {
    throw new Error('Choose a positive amount of video before or after the cue.');
  }
  return { word, beforeMs, afterMs };
}

/** Source-word times are centiseconds. Apply this part’s trim and playback speed to locate the cue. */
function addCueWindows(
  windows: ProjectEditWindow[],
  words: readonly TranscriptWord[],
  span: ClipSpan,
  cue: ReturnType<typeof cueSettings>,
  totalMs: number,
): void {
  for (const word of words) {
    if (
      !word ||
      typeof word.text !== 'string' ||
      !Number.isFinite(word.t0) ||
      !Number.isFinite(word.t1) ||
      word.t0 < 0 ||
      word.t1 < word.t0
    ) {
      throw new Error('A caption has invalid word timings. Regenerate its captions and try again.');
    }
    if (normalizeFillerText(word.text) !== cue.word) continue;
    const fileMs = (word.t0 + word.t1) * 5;
    if (fileMs < span.inMs || fileMs >= span.outMs) continue;
    const offsetMs = (fileMs - span.inMs) / span.speed;
    if (offsetMs >= span.lengthMs) continue;
    const center = span.offsetMs + offsetMs;
    const startMs = Math.max(0, center - cue.beforeMs);
    const endMs = Math.min(totalMs, center + cue.afterMs);
    if (endMs > startMs) windows.push({ startMs, endMs });
  }
}

export function planProjectEdit(
  source: ProjectEditSource,
  options: ProjectCutOptions,
): ProjectEditPlan {
  const layout = projectEditLayout(source.segments, source.takes, source.voiceoverLayout);
  const spans = clipSpans(source.segments, layout);
  const sourceDurationMs = layout?.totalMs ?? source.segments.reduce((t, s) => t + effMs(s), 0);
  if (!(sourceDurationMs > 0)) throw new Error('Add a video beat before creating a cut.');
  const takes = source.voiceoverMuted
    ? []
    : placeVoiceoverTakes(source.takes, source.segments, layout);
  const ranges: ProjectEditWindow[] = [];
  let matchCount = 0;
  const cue = options.mode === 'cue' ? cueSettings(options) : undefined;
  const requireWords = (own: { words: TranscriptWord[]; failed: boolean } | null) => {
    if (!own || own.failed)
      throw new Error(
        'Generate captions for the audible beats and narration, then try the cue cut again.',
      );
    return own.words;
  };

  if (cue && !source.sourceMuted) {
    for (const segment of source.segments) {
      const span = spans.get(segment.id);
      if (!span || span.lengthMs <= 0 || clipRender(segment).muted) continue;
      const words = requireWords(clipWords(segment, source.transcripts));
      addCueWindows(ranges, words, span, cue, sourceDurationMs);
    }
  }
  for (const take of takes) {
    const audible = audibleVoiceoverParts(take)
      .map((part) => voiceoverSpan(part, sourceDurationMs))
      .filter((span) => span.lengthMs > 0);
    if (!audible.length) continue;
    if (cue) {
      const words = requireWords(voiceoverWords(take, take.transcriptModel));
      for (const span of audible) addCueWindows(ranges, words, span, cue, sourceDurationMs);
    } else {
      matchCount++;
      for (const span of audible)
        ranges.push({ startMs: span.offsetMs, endMs: span.offsetMs + span.lengthMs });
    }
  }
  if (cue) matchCount = ranges.length;
  if (!ranges.length) {
    if (cue)
      throw new Error(
        `No audible caption matches “${cue.word}”. Check the cue word and saved captions.`,
      );
    if (source.voiceoverMuted || takes.some((take) => take.muted))
      throw new Error('Unmute a narration take before creating a narration cut.');
    throw new Error('Record a narration take on the current picture before creating a cut.');
  }

  const windows = joinWindows(ranges);
  const durationMs = windows.reduce((t, w) => t + w.endMs - w.startMs, 0);
  return { windows, matchCount, durationMs, sourceDurationMs };
}
