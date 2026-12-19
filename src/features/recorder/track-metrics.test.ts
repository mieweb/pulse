import { expect, it, jest } from '@jest/globals';

import { Spacing } from '@/constants/theme';
import type { Segment } from '@/db/schema';
import {
  boundaryX,
  cursorA11yForAnchor,
  nearestBoundary,
  onClip,
  recorderClipInfo,
  timeAtBoundary,
} from './insert-point';
import { CURSOR_TAG_WIDTH, PREVIEW_WIDTH, STRIP } from './track-metrics';

jest.mock('react-native', () => ({ Platform: { OS: 'ios', select: () => ({}) } }));

it('fits five full-height beats, both cursor caps and Play on a 375 pt phone', () => {
  const content = 2 * STRIP.pad + 5 * STRIP.tileWidth + 4 * STRIP.gap;
  const viewport = 375 - 2 * Spacing.three - PREVIEW_WIDTH - 2 * Spacing.one;
  expect(content).toBeLessThanOrEqual(viewport);
  expect(STRIP.tileHeight).toBe(44);
  expect(STRIP.tileWidth).toBeGreaterThanOrEqual(44);
  expect(boundaryX(0, STRIP)).toBeGreaterThanOrEqual(CURSOR_TAG_WIDTH / 2);
  expect(boundaryX(5, STRIP) + CURSOR_TAG_WIDTH / 2).toBeLessThanOrEqual(content);
});

it('keeps the full thumbnail tappable and the gap available for insertion', () => {
  for (const y of [1, STRIP.tileHeight / 2, STRIP.tileHeight - 1]) {
    const x = boundaryX(3, STRIP);
    expect(onClip(x, y, 5, STRIP)).toBe(false);
    expect(nearestBoundary(x, 5, STRIP)).toBe(3);
    expect(onClip(x - STRIP.gap, y, 5, STRIP)).toBe(true);
    expect(onClip(x + STRIP.gap, y, 5, STRIP)).toBe(true);
  }
});

it('uses the same displayed beats and edited durations for Play and the insertion notice', () => {
  const clips = [
    {
      id: 'first',
      label: '1',
      durationMs: 9000,
      editedFilename: 'cut.mp4',
      editedDurationMs: 2000,
    },
    { id: 'removed', durationMs: 17000 },
    { id: 'still', title: 'Lake', durationMs: 1000, holdEndMs: 3000 },
  ] as Segment[];
  const ids = ['still', 'first'];
  const info = recorderClipInfo(clips, ids);
  expect(timeAtBoundary(info.length, info)).toBe(6000);
  expect(cursorA11yForAnchor({ before: 'first' }, ids, info)).toBe(
    'between Lake and Beat 1, at 0:04',
  );
});
