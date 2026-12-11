import { expect, it } from '@jest/globals';
import { containsOutputFrame, overlayBoundaries, overlayTimeAt } from './overlay-timing';

it('holds one shared overlay frame between word, cue and callout changes', () => {
  const times = overlayBoundaries(
    [
      { x: 0.2, y: 0.4, startMs: 405.5, endMs: 1000 },
      { x: 0.7, y: 0.2, startMs: 1000, endMs: 1500 },
    ],
    [
      {
        t0: 50,
        t1: 125,
        text: 'Hello there',
        words: [
          { t0: 50, t1: 75, text: 'Hello' },
          { t0: 80, t1: 125, text: 'there' },
        ],
      },
    ],
  );
  expect(times).toEqual([0, 405.5, 500, 800, 1000, 1250, 1500]);
  expect(overlayTimeAt(times, 405.49)).toBe(0);
  expect(overlayTimeAt(times, 405.5)).toBe(405.5);
  expect(overlayTimeAt(times, 760)).toBe(500);
  expect(overlayTimeAt(times, 1000)).toBe(1000);
});

it('renders line-level captions and callouts spanning the beginning of a clipped movie', () => {
  expect(
    overlayBoundaries([{ x: 0, y: 0, startMs: -60, endMs: 120 }], [{ t0: 0, t1: 20, text: 'Hi' }]),
  ).toEqual([0, 120, 200]);
});

it('skips only half-open intervals a constant-rate export never draws', () => {
  // Exact reference enumeration in the Apple encoder's clock for a VFR source with fast changes.
  const edges = [0, 0.001, 2, 14, 19, 1000 / 30, 52, 100, 320, 1000 / 3, 333.334, 350, 990];
  const frames = Array.from({ length: 30 }, (_, i) => (i / 30) * 1000);
  edges.slice(1).forEach((end, i) => {
    expect(containsOutputFrame(edges[i], end, 30)).toBe(
      frames.some((ms) => ms >= edges[i] && ms < end),
    );
  });
});
