import { expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { clipIndexAt } from '@/features/editor/timeline-geometry';
import { exampleBeats } from './example-beats';

const movie = readFileSync(resolve(__dirname, '../../../pages/examples/pulse-beats/example.mp4'));

it('reads the actual example chapters and switches beats at their exact start times', () => {
  const beats = exampleBeats(movie);
  expect(beats).toEqual([
    { title: 'Introduction', startMs: 0 },
    { title: 'Demonstration', startMs: 12000 },
    { title: 'Credits', startMs: 24000 },
  ]);
  const starts = beats.map((beat) => beat.startMs);
  expect([0, 11.999, 12, 23.999, 24, 36, 0].map((t) => clipIndexAt(starts, t * 1000))).toEqual([
    0, 0, 1, 1, 2, 2, 0,
  ]);
});

it('rejects an incomplete example instead of showing guessed beat positions', () => {
  expect(() => exampleBeats(movie.subarray(0, 128))).toThrow();
});
