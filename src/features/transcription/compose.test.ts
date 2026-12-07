import { expect, it, jest } from '@jest/globals';
import { captureVoiceoverAnchor } from '@/core/media/voiceover-placement';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { segmentDefaults } from '@/utils/segment-window';
import { composeCaptions, toFileCs, wordTimelineMs } from './compose';

jest.mock('@/db/client', () => ({ db: {} }));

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
