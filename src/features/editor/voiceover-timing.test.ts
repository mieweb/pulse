import { expect, it } from '@jest/globals';
import { fitNarration } from '@/core/media/voiceover-timing';
import { stillVoiceoverAnchor } from '@/core/media/voiceover-placement';
import type { Segment, VoiceoverTake } from '@/db/schema';
import {
  correctionTarget,
  recordingBeat,
  stillForVoiceover,
  takeAtPlayhead,
} from './voiceover-timing';

it.each([
  [11000, 10000, 1.1],
  [12000, 10000, 1.2],
  [12001, 10000, 1],
  [13000, 10000, 1],
  [10000, 8000, 1.25],
  [5000, 4000, 1.25],
  [5001, 4000, 1],
  [5000, 3000, 1],
  [9000, 10000, 1],
  [10000, 10000, 1],
  [3000, 0, 1],
  [3000, -1, 1],
])('fits %i ms in %i ms at %f×', (length, window, rate) => {
  expect(fitNarration(length, window).rate).toBe(rate);
});
it('uses the starting beat and half-open take boundaries including fitted overlaps', () => {
  const layout = { starts: [0, 10000], totalMs: 30000 };
  expect(recordingBeat(layout, 9000)?.endMs).toBe(10000);
  expect(recordingBeat(layout, 10000)?.endMs).toBe(30000);
  expect(recordingBeat(layout, 30000)).toBeNull();
  const first = {
    id: 'under',
    startMs: 0,
    trimStartMs: 100,
    trimEndMs: 10100,
    playbackRate: 1.25,
  } as VoiceoverTake;
  expect(correctionTarget([{ ...first, startMs: 2, recordStartMs: 0 }], 0)?.take.id).toBe(first.id);
  expect(correctionTarget([{ ...first, startMs: 2, recordStartMs: 0 }], 1)).toBeUndefined();
  const top = { ...first, id: 'top', startMs: 2000 };
  expect(correctionTarget([first, top], 7999)?.take.id).toBe('top');
  expect(correctionTarget([first, top], 7999, 'under')?.take.id).toBe('under');
  expect(correctionTarget([first, top], 8000, 'under')?.take.id).toBe('top');
  expect(correctionTarget([first, top], 10000)).toBeUndefined();
});

it('selects the next take at an unselected join and the last sole endpoint', () => {
  const first = {
    id: 'first',
    startMs: 0,
    trimStartMs: 200,
    trimEndMs: 1450,
    playbackRate: 1.25,
  } as VoiceoverTake;
  const next = { ...first, id: 'next', startMs: 1000 };
  expect(takeAtPlayhead([first, next], 1000)?.id).toBe('next');
  expect(takeAtPlayhead([first, next], 2000)?.id).toBe('next');
  expect(takeAtPlayhead([first, next], 2000.01)).toBeUndefined();
  expect(correctionTarget([first, next], 1000, 'first')?.take.id).toBe('next');
  expect(correctionTarget([first, next], 2000, 'next')).toBeUndefined();
});

it('uses the painted bar for playhead selection when a later take was pressed before audio began', () => {
  const under = {
    id: 'under',
    startMs: 100,
    trimStartMs: 0,
    trimEndMs: 500,
    playbackRate: 1,
  } as VoiceoverTake;
  const top = { ...under, id: 'top', recordStartMs: 180, startMs: 205 };
  expect(takeAtPlayhead([under, top], 180)?.id).toBe('under');
  expect(takeAtPlayhead([under, top], 205)?.id).toBe('top');
  expect(takeAtPlayhead([top], 180)).toBeUndefined();
  expect(correctionTarget([under, top], 180)?.take.id).toBe('top');
});

it('opens a whole still from its playhead or linked recording, and preserves ordinary overlapping takes', () => {
  const still = {
    id: 'still',
    voiceoverLineage: 'origin',
    stillImage: 'shot.jpg',
    durationMs: 3000,
  } as Segment;
  const video = { id: 'video' } as Segment;
  const layout = { starts: [0, 2000], totalMs: 5000 };
  const rows = [video, still];
  expect(stillForVoiceover(rows, layout, 1999)).toBeUndefined();
  expect(stillForVoiceover(rows, layout, 2500)).toBe('still');
  expect(stillForVoiceover(rows, layout, 2500, null)).toBeUndefined();
  const linked = stillVoiceoverAnchor(still, 2000, rows);
  expect(stillForVoiceover(rows, layout, 1600, linked)).toBe('still');
  expect(
    stillForVoiceover([video, { ...still, editedFilename: 'baked.mp4' }], layout, 1600, linked),
  ).toBeUndefined();
});
