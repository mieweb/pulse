import { readPictureLayout } from '@/core/media/voiceover-layout';
import {
  placeVoiceoverTakes,
  recordedPictureLayout,
  type VoiceoverPart,
} from '@/core/media/voiceover-placement';
import { takeDuration } from '@/core/media/voiceover-timing';
import type { ClipWords } from '@/db/clip-transcripts';
import { parseCaptionEdit } from '@/db/captions';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { clipRender, effMs } from '@/utils/segment-window';

import { voiceoverWords } from './voiceover-words';
import { MIN_WORD_CS, seedStarts, type CaptionWord } from './caption-edits';
import { joinWords, linesFromWords } from './group-lines';
import type { TranscriptLine, TranscriptWord } from './whisper';

export { voiceoverWords } from './voiceover-words';

/** A caption on the draft's timeline, and where its words are in its clip's words. */
export type CaptionLine = TranscriptLine & {
  clipId: string;
  /** The audible piece this narration line belongs to after picture cuts. */
  span?: ClipSpan;
  /** The line's words are `from` … `to` (exclusive) of the clip's words (`clipWords`). */
  from: number;
  to: number;
};

/** The first edit freezes the sentences shown, in source-word order even when
 * a picture reorder makes later words of a narration take appear first. */
export function seedCaptionWords(
  id: string,
  words: readonly CaptionWord[],
  lines: readonly CaptionLine[],
) {
  const shown = lines.filter((l) => l.clipId === id).sort((a, b) => a.from - b.from);
  return seedStarts(
    words,
    shown.map((l) => l.from),
    shown.at(-1)?.to ?? 0,
  );
}

/** The draft's captions, composed from what its clips have so far. */
export type Composed = {
  lines: CaptionLine[];
  /** Clips that speak with no transcript of the file they play yet (the queue's work). */
  missing: string[];
  /** Clips the model couldn't transcribe. */
  failed: string[];
};

/**
 * A clip's words, in the file it plays (centiseconds): the person's edit when it's of that file,
 * else the model's transcript of it. `null` while there's neither.
 */
export function clipWords(
  s: Segment,
  clips: ReadonlyMap<string, ClipWords>,
): { words: CaptionWord[]; edited: boolean; failed: boolean } | null {
  const file = clipRender(s).file;
  const edit = parseCaptionEdit(s.captionEdit);
  if (edit && edit.file === file) return { words: edit.words, edited: true, failed: false };
  const own = clips.get(s.id);
  if (!own || own.file !== file) return null;
  return { words: own.words, edited: false, failed: own.failed };
}

/**
 * Where the clips sit on the timeline: the preview's own positions when it reported them for
 * these clips (`starts`, one per clip with length, in order; `totalMs` ends the last), else their
 * lengths summed. They differ: pulse-editor ends an untrimmed clip at its video track's end on
 * iOS (its file's end on Android), and captions placed by summed lengths drifted later clip by
 * clip from the picture and the waveform.
 */
export type ClipLayout = { starts: readonly number[]; totalMs: number };

function placements(segments: readonly Segment[], layout?: ClipLayout) {
  const placed = segments.filter((s) => effMs(s) > 0);
  const engine = layout && layout.starts.length === placed.length ? layout : null;
  let offsetMs = 0;
  return placed.map((s, i) => {
    const sum = { s, offsetMs, lengthMs: effMs(s) };
    offsetMs += sum.lengthMs;
    if (!engine) return sum;
    const start = engine.starts[i];
    const end = i + 1 < engine.starts.length ? engine.starts[i + 1] : engine.totalMs;
    return { s, offsetMs: start, lengthMs: Math.max(0, end - start) };
  });
}

/**
 * The draft's captions from its clips' words, through the clips' edits: clips in order
 * (zero-length ones left out, as the merge leaves them out), a muted clip's words dropped, a word
 * kept while its middle is inside the clip's trim window, and its times moved to the draft's
 * timeline: `start + (t - in) / speed`. Each clip's words make their own lines, so a caption never
 * runs across a cut (or over a muted clip between two that speak). Times stay in centiseconds.
 * Complete when `missing` is empty.
 */
export function composeCaptions(
  segments: readonly Segment[],
  clips: ReadonlyMap<string, ClipWords>,
  layout?: ClipLayout,
  narration?: NarrationCaptions,
): Composed {
  layout ??=
    readPictureLayout(segments, narration?.voiceoverLayout) ??
    recordedPictureLayout(narration?.takes ?? [], segments);
  const placed = placements(segments, layout);
  const last = placed[placed.length - 1];
  const totalMs = last ? last.offsetMs + last.lengthMs : 0;
  let lines: CaptionLine[] = [];
  const missing: string[] = [];
  const failed: string[] = [];
  if (!narration?.sourceMuted) {
    for (const { s, offsetMs, lengthMs } of placed) {
      const r = clipRender(s);
      if (r.muted) continue;
      const own = clipWords(s, clips);
      if (!own) missing.push(s.id);
      else if (own.failed) failed.push(s.id);
      else
        lines.push(
          ...sourceLines(s.id, own.words, {
            offsetMs,
            lengthMs,
            inMs: r.inMs,
            outMs: r.outMs,
            speed: r.speed,
          }),
        );
    }
  }
  if (narration && !narration.voiceoverMuted) {
    // Resolve newer takes first. When a newer take splits an older cue, earlier
    // narration and video words can still fill the gap between its surviving words.
    const takes = placeVoiceoverTakes(narration.takes, segments, layout).sort(
      (a, b) => b.sequence - a.sequence,
    );
    let narrationLines: CaptionLine[] = [];
    for (const take of takes) {
      const spans = voiceoverCaptionSpans(take.parts, totalMs);
      if (!spans.length) continue;
      const own = voiceoverWords(take, narration.modelId);
      if (!own) missing.push(take.id);
      else if (own.failed) failed.push(take.id);
      else {
        const lines = spans.flatMap((span) =>
          sourceLines(take.id, own.words, span).map((line) => ({ ...line, span })),
        );
        narrationLines = overlayLines(lines, narrationLines);
      }
    }
    lines = overlayLines(lines, narrationLines);
  }
  return { lines, missing, failed };
}

export type NarrationCaptions = {
  voiceoverLayout?: string | null;
  takes: readonly VoiceoverTake[];
  sourceMuted: boolean;
  voiceoverMuted: boolean;
  modelId: string | null;
};

export function voiceoverSpan(take: VoiceoverPart, totalMs: number): ClipSpan {
  const speed = take.playbackRate ?? 1;
  const lengthMs = Math.max(0, Math.min(totalMs - take.startMs, takeDuration(take)));
  return {
    offsetMs: take.startMs,
    lengthMs,
    inMs: take.trimStartMs,
    outMs: take.trimStartMs + lengthMs * speed,
    speed,
  };
}

/** Where a source word is drawn in this clip or narration part, including a word
 * straddling a trim whose midpoint still belongs to the visible window. */
export function wordOnTimeline(word: TranscriptWord, span: ClipSpan): TranscriptWord | null {
  const mid = ((word.t0 + word.t1) / 2) * 10;
  if (mid < span.inMs || mid >= span.outMs) return null;
  return { text: word.text, t0: timelineCs(span, word.t0), t1: timelineCs(span, word.t1) };
}

/** Keep a spoken word whole across a speed change. A real cut in its audio still bounds the cue. */
export function voiceoverCaptionSpans(
  parts: readonly VoiceoverPart[],
  totalMs: number,
): ClipSpan[] {
  const spans: ClipSpan[] = [];
  for (const part of parts) {
    const next = voiceoverSpan(part, totalMs);
    if (next.lengthMs <= 0) continue;
    const previous = spans.at(-1);
    if (
      previous &&
      Math.abs(previous.outMs - next.inMs) < 1e-5 &&
      Math.abs(previous.offsetMs + previous.lengthMs - next.offsetMs) < 1e-5
    ) {
      previous.sections ??= [{ ...previous }];
      previous.sections.push(next);
      previous.outMs = next.outMs;
      previous.lengthMs = next.offsetMs + next.lengthMs - previous.offsetMs;
    } else spans.push(next);
  }
  return spans;
}

function sourceLines(sourceId: string, sourceWords: CaptionWord[], span: ClipSpan): CaptionLine[] {
  const lines: CaptionLine[] = [];
  // Each timeline word, and the index of the clip word it came from.
  const index = new Map<TranscriptWord, number>();
  const words: TranscriptWord[] = [];
  sourceWords.forEach((w, i) => {
    const mapped = wordOnTimeline(w, span);
    if (!mapped) return;
    index.set(mapped, i);
    words.push(mapped);
  });
  // An edited clip's sentences are where the person put them; otherwise grouped by length.
  const byStarts = sourceWords.some((w) => w.start);
  const grouped: TranscriptLine[] = [];
  if (byStarts) {
    let run: TranscriptWord[] = [];
    const flush = () => {
      if (!run.length) return;
      grouped.push({
        text: joinWords(run),
        t0: run[0].t0,
        t1: run[run.length - 1].t1,
        words: run,
      });
      run = [];
    };
    for (const w of words) {
      if (sourceWords[index.get(w) ?? 0]?.start) flush();
      run.push(w);
    }
    flush();
  }
  for (const line of byStarts ? grouped : linesFromWords(words)) {
    const first = line.words?.[0];
    const last = line.words?.[line.words.length - 1];
    if (!first || !last) continue;
    lines.push({
      ...line,
      clipId: sourceId,
      from: index.get(first) ?? 0,
      to: (index.get(last) ?? 0) + 1,
    });
  }
  return lines;
}

/** Preserve each visible word's source index. If narration interrupts a lower-priority cue,
 * split the cue at the interruption and keep words whose midpoint falls on the visible side. */
function overlayLines(base: CaptionLine[], top: CaptionLine[]): CaptionLine[] {
  if (!top.length) return base;
  if (!base.length) return top;
  const midpoint = (w: TranscriptWord) => (w.t0 + w.t1) / 2;
  const out: CaptionLine[] = [];
  let first = 0;
  for (const line of base) {
    while (first < top.length && top[first].t1 <= line.t0) first++;
    if (first === top.length || line.t1 <= top[first].t0) {
      out.push(line);
      continue;
    }
    let begin = line.t0;
    const slice = (end: number) => {
      if (end <= begin || !line.words?.length) return;
      const firstWord = line.words.findIndex((w) => midpoint(w) >= begin);
      if (firstWord < 0) return;
      const words: TranscriptWord[] = [];
      for (const word of line.words.slice(firstWord)) {
        if (midpoint(word) >= end) break;
        words.push({ ...word, t0: Math.max(begin, word.t0), t1: Math.min(end, word.t1) });
      }
      if (words.length) {
        const from = line.from + firstWord;
        out.push({
          clipId: line.clipId,
          ...(line.span && { span: line.span }),
          from,
          to: from + words.length,
          words,
          text: joinWords(words),
          t0: words[0].t0,
          t1: words[words.length - 1].t1,
        });
      }
    };
    for (let i = first; i < top.length && top[i].t0 < line.t1; i++) {
      slice(top[i].t0);
      begin = Math.max(begin, top[i].t1);
    }
    slice(line.t1);
  }
  return [...out, ...top].sort((a, b) => a.t0 - b.t0);
}

/** Where a clip sits on the timeline and the part of its file it plays (ms). */
export type ClipSpan = {
  offsetMs: number;
  lengthMs: number;
  inMs: number;
  outMs: number;
  speed: number;
  /** Consecutive portions of the same audio with different rates. */
  sections?: ClipSpan[];
};

/** Each clip's span, by id, as composeCaptions lays the clips out. */
export function clipSpans(
  segments: readonly Segment[],
  layout?: ClipLayout,
): Map<string, ClipSpan> {
  const out = new Map<string, ClipSpan>();
  for (const { s, offsetMs, lengthMs } of placements(segments, layout)) {
    const r = clipRender(s);
    out.set(s.id, { offsetMs, lengthMs, inMs: r.inMs, outMs: r.outMs, speed: r.speed });
  }
  return out;
}

/** Timeline ms → the clip's file time, centiseconds. */
export function toFileCs(span: ClipSpan, tlMs: number): number {
  const section =
    span.sections?.find((s) => tlMs < s.offsetMs + s.lengthMs) ?? span.sections?.at(-1) ?? span;
  return (section.inMs + (tlMs - section.offsetMs) * section.speed) / 10;
}

/** A source-word time on the current picture clock, including a rate change inside the word. */
export function wordTimelineMs(span: ClipSpan, fileCs: number): number {
  const sourceMs = fileCs * 10;
  const section = span.sections?.find((s) => sourceMs < s.outMs) ?? span.sections?.at(-1) ?? span;
  const ms = section.offsetMs + (sourceMs - section.inMs) / section.speed;
  return Math.min(span.offsetMs + span.lengthMs, Math.max(span.offsetMs, ms));
}

/** The clip's file time (centiseconds) → timeline centiseconds, as captions are drawn: kept
 * within the clip, rounded to whole centiseconds. */
export function timelineCs(span: ClipSpan, fileCs: number): number {
  return Math.round(wordTimelineMs(span, fileCs) / 10);
}

/** The line at timeline `posCs` (centiseconds): its index in `lines` (sorted), or -1. */
export function lineAt(lines: readonly TranscriptLine[], posCs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const l = lines[mid];
    if (posCs < l.t0) hi = mid - 1;
    // Half-open (up to, not including, its end): where two touch, the later one has it.
    else if (posCs >= l.t1) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/**
 * What word `word` of sentence `line` can be dragged to (timeline ms), or null: its box, its
 * start within lo0 … hi0 and its end within lo1 … hi1. Each edge moves only its own word and stops
 * at the neighbouring word's edge (or the sentence's, or the clip's), so words never overlap, and
 * the word stays at least MIN_WORD_CS long in its file's time.
 */
export function wordGripLimits(
  lines: readonly CaptionLine[],
  line: number,
  word: number,
  spans: ReadonlyMap<string, ClipSpan>,
): { box: { t0: number; t1: number }; lo0: number; hi0: number; lo1: number; hi1: number } | null {
  const l = lines[line];
  const span = l?.span ?? (l ? spans.get(l.clipId) : undefined);
  const ws = l?.words ?? [];
  const w = ws[word];
  if (!l || !span || !w) return null;
  const prev = line > 0 && lines[line - 1].clipId === l.clipId ? lines[line - 1] : null;
  const next =
    line + 1 < lines.length && lines[line + 1].clipId === l.clipId ? lines[line + 1] : null;
  const lo = Math.max(span.offsetMs, prev ? prev.t1 * 10 : 0);
  const hi = Math.min(span.offsetMs + span.lengthMs, next ? next.t0 * 10 : Infinity);
  // The shortest a word can be on the timeline: MIN_WORD_CS in its file's time (what setTimes
  // keeps), shorter when sped up and longer when slowed down.
  const latestStart = wordTimelineMs(span, toFileCs(span, w.t1 * 10) - MIN_WORD_CS);
  const earliestEnd = wordTimelineMs(span, toFileCs(span, w.t0 * 10) + MIN_WORD_CS);
  const pw = ws[word - 1];
  const nw = ws[word + 1];
  const lo0 = pw ? pw.t1 * 10 : lo;
  const hi1 = nw ? nw.t0 * 10 : hi;
  return {
    box: { t0: w.t0 * 10, t1: w.t1 * 10 },
    // Never a reversed range: a word already that short keeps the edge where it is.
    lo0,
    hi0: Math.max(lo0, w.t0 * 10, latestStart),
    lo1: Math.min(hi1, w.t1 * 10, earliestEnd),
    hi1,
  };
}
