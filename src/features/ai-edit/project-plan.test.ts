import { describe, expect, it, jest } from '@jest/globals';

import { captureVoiceoverAnchor } from '@/core/media/voiceover-placement';
import { savePictureLayout } from '@/core/media/voiceover-layout';
import type { TranscriptWord } from '@/core/types/transcription';
import type { ClipWords } from '@/db/clip-transcripts';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { planProjectEdit, type ProjectEditSource } from './project-plan';

jest.mock('@/db/client', () => ({}));

const beat = (id: string, durationMs: number, overrides?: Partial<Segment>) =>
  ({ id, durationMs, originalFilename: id, ...overrides }) as Segment;

const take = (startMs: number, durationMs: number, overrides?: Partial<VoiceoverTake>) =>
  ({
    id: 'voice',
    startMs,
    durationMs,
    trimStartMs: 0,
    trimEndMs: durationMs,
    playbackRate: 1,
    filename: 'voice.caf',
    ...overrides,
  }) as VoiceoverTake;

const word = (text: string, t0: number, t1 = t0): TranscriptWord => ({ text, t0, t1 });
const transcript = (segmentId: string, ...words: TranscriptWord[]): [string, ClipWords] => [
  segmentId,
  { segmentId, file: segmentId, words, failed: false },
];

const picture = beat('screen', 10000);
const source = (overrides: Partial<ProjectEditSource> = {}): ProjectEditSource => ({
  segments: [picture],
  takes: [],
  transcripts: new Map(),
  sourceMuted: false,
  voiceoverMuted: false,
  ...overrides,
});
const narration = { mode: 'narration' } as const;
const cue = { mode: 'cue' } as const;

describe('project timeline cuts', () => {
  it('includes the frozen ending in a narration cut without a native layout', () => {
    const segments = [beat('screen', 3000, { holdEndMs: 1500 })];
    const voice = take(3800, 700);
    voice.pictureAnchor = captureVoiceoverAnchor(voice, segments);
    const plan = planProjectEdit(source({ segments, takes: [voice] }), narration);
    expect(plan.sourceDurationMs).toBe(4500);
    expect(plan.windows).toEqual([{ startMs: 3800, endMs: 4500 }]);
  });

  it('keeps each audible take at its actual trim and rate, combining overlaps and clamping at picture end', () => {
    const plan = planProjectEdit(
      source({
        takes: [
          take(8500, 4000),
          take(11000, 500),
          take(3100, 500),
          take(1500, 4000, { trimStartMs: 500, trimEndMs: 3000, playbackRate: 1.25 }),
        ],
      }),
      narration,
    );
    expect(plan).toEqual({
      matchCount: 3,
      durationMs: 3600,
      sourceDurationMs: 10000,
      windows: [
        { startMs: 1500, endMs: 3600 },
        { startMs: 8500, endMs: 10000 },
      ],
    });
  });

  it('follows picture-anchored narration as earlier beats move and uses native beat lengths when available', () => {
    const intro = beat('intro', 2000);
    const v = take(2800, 400);
    v.pictureAnchor = captureVoiceoverAnchor(v, [intro, picture]);
    expect(planProjectEdit(source({ takes: [v] }), narration).windows).toEqual([
      { startMs: 800, endMs: 1200 },
    ]);
    expect(() => planProjectEdit(source({ segments: [intro], takes: [v] }), narration)).toThrow(
      /narration take/,
    );
    const segments = [intro, picture];
    const voiceoverLayout = savePictureLayout(segments, { starts: [0, 1920], totalMs: 11920 });
    const transcripts = new Map([transcript('intro'), transcript('screen', word('cue', 20))]);
    expect(
      planProjectEdit(source({ segments, voiceoverLayout, transcripts }), {
        ...cue,
        cue: 'cue',
      }).windows,
    ).toEqual([{ startMs: 2110, endMs: 2220 }]);
  });

  it('uses an exact whole word, mapped through trim and speed, even when its surrounding window crosses a beat boundary', () => {
    const intro = beat('intro', 2000, {
      editState: JSON.stringify({
        v: 1,
        startMs: 1000,
        endMs: 2000,
        speed: 2,
        rotation: 0,
        muted: false,
      }),
    });
    const clips = new Map([
      transcript('intro', word('beep', 50), word('beeping', 140, 150), word('“BEEP!”', 180, 200)),
      transcript('screen'),
    ]);
    expect(
      planProjectEdit(
        source({ segments: [beat('empty', 0), intro, picture], transcripts: clips }),
        cue,
      ),
    ).toMatchObject({
      matchCount: 1,
      sourceDurationMs: 10500,
      durationMs: 110,
      windows: [{ startMs: 440, endMs: 550 }],
    });
  });

  it('prefers corrected file-matched words, merges overlapping cue windows and bounds edge cues', () => {
    const edited = {
      ...picture,
      captionEdit: JSON.stringify({
        file: 'screen',
        words: [word('acción.', 0), word('ACCIÓN', 10), word('acción', 999, 1000)],
      }),
    };
    const plan = planProjectEdit(
      source({
        segments: [edited],
        transcripts: new Map([transcript('screen', word('wrong', 250))]),
      }),
      { ...cue, cue: 'ACCIÓN', beforeMs: 200, afterMs: 100 },
    );
    expect(plan.matchCount).toBe(3);
    expect(plan.windows).toEqual([
      { startMs: 0, endMs: 200 },
      { startMs: 9795, endMs: 10000 },
    ]);
  });

  it('maps narration words from their audio-file clock and respects muted source and narration tracks', () => {
    const v = take(1000, 3500, {
      trimStartMs: 1000,
      trimEndMs: 3500,
      playbackRate: 1.25,
      transcriptStatus: 'done',
      transcriptModel: 'model',
      transcriptWords: JSON.stringify([word('beep', 50), word('beep', 200, 225)]),
    });
    expect(planProjectEdit(source({ sourceMuted: true, takes: [v] }), cue)).toMatchObject({
      matchCount: 1,
      windows: [{ startMs: 1890, endMs: 2000 }],
    });
    const transcripts = new Map([transcript('screen', word('beep', 500))]);
    expect(
      planProjectEdit(source({ takes: [v], transcripts, voiceoverMuted: true }), cue),
    ).toMatchObject({
      matchCount: 1,
      windows: [{ startMs: 4990, endMs: 5100 }],
    });
    expect(() => planProjectEdit(source({ takes: [v], voiceoverMuted: true }), narration)).toThrow(
      /Unmute/,
    );
  });

  it('ignores a muted take in both cut modes even when its words are missing', () => {
    const silent = take(4000, 1000, { muted: true });
    const audible = take(1000, 500);
    expect(planProjectEdit(source({ takes: [silent, audible] }), narration)).toMatchObject({
      matchCount: 1,
      windows: [{ startMs: 1000, endMs: 1500 }],
    });
    const transcripts = new Map([transcript('screen', word('beep', 200))]);
    const muted = source({ takes: [silent], transcripts });
    expect(planProjectEdit(muted, cue).windows).toEqual([{ startMs: 1990, endMs: 2100 }]);
    expect(() => planProjectEdit(muted, narration)).toThrow(/Unmute a narration take/);
  });

  it('distinguishes missing/stale captions from a complete transcript with no cue; never invents ranges', () => {
    expect(() => planProjectEdit(source(), cue)).toThrow(/Generate captions/);
    const stale = { ...picture, editedFilename: 'baked', editedDurationMs: 10000 };
    const transcripts = new Map([transcript('screen', word('beep', 100))]);
    expect(() => planProjectEdit(source({ segments: [stale], transcripts }), cue)).toThrow(
      /Generate captions/,
    );
    const muted = {
      ...picture,
      editState: JSON.stringify({
        v: 1,
        startMs: 0,
        endMs: 10000,
        speed: 1,
        rotation: 0,
        muted: true,
      }),
    };
    expect(() => planProjectEdit(source({ segments: [muted], transcripts }), cue)).toThrow(
      /No audible caption/,
    );
    expect(() => planProjectEdit(source({ transcripts }), { ...cue, cue: 'tap' })).toThrow(
      /No audible caption/,
    );
    expect(() => planProjectEdit(source({ transcripts }), { ...cue, cue: 'two words' })).toThrow(
      /one spoken/,
    );
    expect(() => planProjectEdit(source({ transcripts }), { ...cue, afterMs: NaN })).toThrow(
      /positive/,
    );
    expect(() =>
      planProjectEdit(source({ transcripts }), { ...cue, beforeMs: 0, afterMs: 0 }),
    ).toThrow(/positive/);
  });
});
