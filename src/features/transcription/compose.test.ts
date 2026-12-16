import { expect, it, jest } from '@jest/globals';
import { captureVoiceoverAnchor } from '@/core/media/voiceover-placement';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { segmentDefaults } from '@/utils/segment-window';
import { clipSpans, composeCaptions, toFileCs, wordGripLimits, wordTimelineMs } from './compose';

jest.mock('@/db/client', () => ({ db: {} }));

it('shows the audible take beneath a muted one and ignores missing words on muted takes', () => {
  const segment = { id: 'video', originalFilename: 'video.mp4', durationMs: 1000 } as Segment;
  const take = {
    id: 'first',
    filename: 'audio.caf',
    sequence: 1,
    startMs: 0,
    durationMs: 1000,
    trimStartMs: 0,
    trimEndMs: 1000,
    playbackRate: 1,
    captionEdit: JSON.stringify({
      file: 'audio.caf',
      words: [{ text: 'first', t0: 0, t1: 50 }],
    }),
  } as VoiceoverTake;
  const composed = composeCaptions([segment], new Map(), undefined, {
    takes: [
      take,
      { ...take, id: 'second', sequence: 2, muted: true },
      { ...take, id: 'third', sequence: 3, muted: true, captionEdit: null },
    ],
    sourceMuted: true,
    voiceoverMuted: false,
    modelId: null,
  });
  expect(composed.lines.map((line) => line.clipId)).toEqual(['first']);
  expect(composed.missing).toEqual([]);
});

it.each([
  { speed: 1, motionMs: 2000, audibleMs: 2000, measured: false },
  { speed: 2, motionMs: 990, audibleMs: 990, measured: true },
  { speed: 2, motionMs: 1010, audibleMs: 1000, measured: true },
])(
  'bounds source captions and grips to $audibleMs ms ($speed×, motion $motionMs ms)',
  ({ speed, motionMs, audibleMs, measured }) => {
    const video = {
      id: 'video',
      originalFilename: 'source.mp4',
      durationMs: 4000,
      holdEndMs: 1500,
    } as Segment;
    const next = { id: 'next', originalFilename: 'next.mp4', durationMs: 1000 } as Segment;
    video.editState = JSON.stringify({
      ...segmentDefaults(video),
      startMs: 1000,
      endMs: 3000,
      speed,
    });
    const nextMs = motionMs + 1500;
    const layout = measured ? { starts: [0, nextMs], totalMs: nextMs + 1000 } : undefined;
    const words = new Map([
      [
        video.id,
        {
          segmentId: video.id,
          file: video.originalFilename,
          failed: false,
          words: [
            { text: 'edge', t0: 260, t1: 330 },
            { text: 'outside', t0: 335, t1: 355 },
          ],
        },
      ],
      [
        next.id,
        {
          segmentId: next.id,
          file: next.originalFilename,
          failed: false,
          words: [{ text: 'next', t0: 0, t1: 20 }],
        },
      ],
    ]);
    const take = {
      id: 'voice',
      filename: 'voice.caf',
      sequence: 1,
      startMs: motionMs + 500,
      durationMs: 400,
      trimStartMs: 0,
      trimEndMs: 400,
      playbackRate: 1,
      captionEdit: JSON.stringify({
        file: 'voice.caf',
        words: [{ text: 'narration', t0: 0, t1: 40 }],
      }),
    } as VoiceoverTake;
    const picture = [video, next];
    take.pictureAnchor = captureVoiceoverAnchor(take, picture, layout);
    const { lines } = composeCaptions(picture, words, layout, {
      takes: [take],
      sourceMuted: false,
      voiceoverMuted: false,
      modelId: null,
    });
    expect(lines.map(({ text, t0, t1 }) => [text, t0, t1])).toEqual([
      ['edge', 160 / speed, audibleMs / 10],
      ['narration', motionMs / 10 + 50, motionMs / 10 + 90],
      ['next', nextMs / 10, nextMs / 10 + 20],
    ]);
    const spans = clipSpans(picture, layout);
    expect(wordGripLimits(lines, 0, 0, spans)).toMatchObject({
      box: { t0: 1600 / speed, t1: audibleMs },
      hi1: audibleMs,
    });
    expect(wordGripLimits(lines, 1, 0, spans)?.hi1).toBe(motionMs + 900);
  },
);

it('keeps a word spanning a speed change aligned from its first sound to its last', () => {
  const original = ['a', 'b'].map(
    (id) => ({ id, originalFilename: id, durationMs: 1000 }) as Segment,
  );
  const edited = original.map((s, i) => ({
    ...s,
    editState: JSON.stringify({ ...segmentDefaults(s), speed: i === 0 ? 2 : 0.5 }),
  }));
  const take = {
    id: 'take',
    filename: 'one.caf',
    startMs: 0,
    recordStartMs: 0,
    sequence: 1,
    trimStartMs: 0,
    trimEndMs: 2000,
    durationMs: 2000,
    playbackRate: 1,
    captionEdit: JSON.stringify({
      file: 'one.caf',
      words: [{ text: 'crossing', t0: 80, t1: 120 }],
    }),
  } as VoiceoverTake;
  const { lines } = composeCaptions(edited, new Map(), undefined, {
    takes: [{ ...take, pictureAnchor: captureVoiceoverAnchor(take, original) }],
    sourceMuted: true,
    voiceoverMuted: false,
    modelId: null,
  });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ text: 'crossing', t0: 40, t1: 90 });
  const span = lines[0].span!;
  expect(toFileCs(span, 400)).toBe(80);
  expect(toFileCs(span, 900)).toBe(120);
  expect(wordTimelineMs(span, 100)).toBe(500);
});
