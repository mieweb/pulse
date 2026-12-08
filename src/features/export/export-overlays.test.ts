import { expect, it, jest } from '@jest/globals';
import * as media from '@/core/media/callout';
import { makeFollowTrack, type FollowSample } from '@/core/media/callout-follow';
import type { CalloutData } from '@/core/media/callout';
import type { Segment } from '@/db/schema';
import { overlayBoundaries } from '@/features/transcription/overlay-timing';
import { calloutClockFiles, makeExportOverlays } from './export-overlays';

it('invalidates saved movies for changed motion while confidence alone leaves the painted frames reusable', () => {
  function movie(
    x: number,
    score: number,
    more: FollowSample[] = [],
    locked = false,
    { durationMs = 1000, keepLoss = false } = {},
  ) {
    const callout: CalloutData = {
      id: 'star',
      type: 'circle',
      x: 0.2,
      y: 0.4,
      startMs: 0,
      keepLoss,
      endMs: durationMs,
      follow: makeFollowTrack(
        {
          referenceMs: 0,
          referenceX: 0.2,
          referenceY: 0.4,
          startMs: 0,
          endMs: durationMs,
          video: { width: 1080, height: 1920, rotation: 0 },
        },
        [[0, 0.2, 0.4, 1, true], [150, x, 0.8, 0.96, true], [600, x, 0.8, score, locked], ...more],
      ),
    };
    const segment = {
      id: 'clip',
      originalFilename: 'one.mp4',
      durationMs,
      callouts: JSON.stringify([callout]),
    } as Segment;
    return makeExportOverlays([segment], null, [{ text: 'Look', t0: 20, t1: 90 }]);
  }
  const original = movie(0.3, 0.1);
  expect(movie(0.7, 0.1).key).not.toBe(original.key);
  const moving: FollowSample[] = Array.from({ length: 250 }, (_, i) => [
    601 + i,
    i / 250,
    0.8,
    1,
    true,
  ]);
  const longKey = movie(0.3, 0.1, moving).key;
  expect(longKey).not.toBe(original.key);
  expect(movie(0.3, 0.2).key).toBe(original.key);
  expect(original.callouts[0].endMs).toBe(600);
  expect(overlayBoundaries(original.callouts, original.lines)).toEqual([0, 150, 200, 600, 900]);
  expect(original.callouts[0].review).toEqual([{ startMs: 600, endMs: 1000 }]);
  // Former exports of this row painted through the end exactly like a continuously locked mark.
  const previousPaint = movie(0.3, 0.1, [], true);
  expect(original.key).not.toBe(previousPaint.key);
  expect(longKey.length).toBe(previousPaint.key.length);
  const reacquired = movie(0.3, 0.1, [[950, 0.3, 0.8, 1, true]]);
  expect(reacquired.key).toBe(previousPaint.key);
  expect(reacquired.callouts[0].endMs).toBe(1000);
  expect(reacquired.callouts[0].review).toEqual([{ startMs: 600, endMs: 950 }]);
  expect(reacquired.callouts[0].terminalLossMs).toBeUndefined();

  const returns: FollowSample[] = [[2300, 0.7, 0.8, 0.95, true]];
  const hidden = movie(0.3, 0.1, returns, false, { durationMs: 3000 });
  const keep = movie(0.3, 0.1, returns, false, { durationMs: 3000, keepLoss: true });
  expect(overlayBoundaries(hidden.callouts, hidden.lines)).toEqual([
    0, 150, 200, 900, 1600, 2300, 3000,
  ]);
  expect(overlayBoundaries(keep.callouts, keep.lines)).toEqual([0, 150, 200, 900, 2300, 3000]);
  expect(hidden.key).not.toBe(keep.key);
  expect(movie(0.3, 0.1, [], false, { keepLoss: true }).key).toBe(original.key);
});

it('excludes a saved spotlight with no locked frames from the movie while leaving captions intact', () => {
  const mark = { id: 'lost', type: 'arrow', x: 0.3, y: 0.4, startMs: 0, endMs: 900 } as const;
  const follow = makeFollowTrack(
    {
      startMs: 0,
      endMs: 900,
      referenceMs: 0,
      referenceX: mark.x,
      referenceY: mark.y,
      video: { width: 320, height: 240, rotation: 0 },
    },
    [[0, mark.x, mark.y, 0, false]],
  );
  const clip = {
    id: 'clip',
    durationMs: 1000,
    originalFilename: 'one.mp4',
    callouts: JSON.stringify([{ ...mark, follow }]),
  } as Segment;
  const captions = [{ text: 'Still here', t0: 5, t1: 100 }];
  const movie = makeExportOverlays([clip], null, captions);
  expect(movie.callouts).toEqual([]);
  expect(movie.key).toBe(makeExportOverlays([{ ...clip, callouts: null }], null, captions).key);
  expect(overlayBoundaries(movie.callouts, movie.lines)).toEqual([0, 50, 1000]);
});

it('reuses the decoded row between cold frame-clock lookup and export and observes replacements', () => {
  const data = { id: 'migrated', type: 'rectangle', x: 0.5, y: 0.5, startMs: 500, endMs: 1000 };
  const row = {
    id: 'clip',
    originalFilename: 'one.mp4',
    durationMs: 2000,
    editState: JSON.stringify({ startMs: 300, endMs: 1500, speed: 1, rotation: 0 }),
    callouts: JSON.stringify([data]),
  } as Segment;
  const read = jest.spyOn(media, 'calloutsFromSegment');
  try {
    expect(calloutClockFiles([row])).toEqual(['one.mp4']);
    expect(makeExportOverlays([row]).ready).toBe(false);
    expect(makeExportOverlays([row], null, [], null, new Map([['one.mp4', 40]])).ready).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    row.callouts = JSON.stringify([{ ...data, frameMs: 40 }]);
    expect(calloutClockFiles([row])).toEqual([]);
    expect(makeExportOverlays([row]).ready).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    row.voiceoverLineage = 'original:clip';
    expect(makeExportOverlays([row]).callouts).toEqual([]);
  } finally {
    read.mockRestore();
  }
});
