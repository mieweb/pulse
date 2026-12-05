import { expect, it } from '@jest/globals';
import { calloutAt, movedTarget } from './callout-drag';
import { outlineGeometry } from './callout-geometry';

const bottom = {
  id: 'under',
  startMs: 10,
  endMs: 260,
  x: 0.5,
  y: 0.5,
  hit: outlineGeometry('circle', 50, 100, 100, 200, 1),
};
const top = { ...bottom, id: 'over', startMs: 80, endMs: 220 };
const stack = [bottom, top];

it('picks the top visible shape or the selected shape where they overlap', () => {
  expect(calloutAt(stack, 80, 52, 102, 0)?.id).toBe('over');
  expect(calloutAt(stack, 80, 52, 102, 0, 'under')?.id).toBe('under');
  expect(calloutAt(stack, 220, 52, 102, 0, 'over')?.id).toBe('under');
  expect(calloutAt(stack, 260, 52, 102, 0)).toBeUndefined();
  expect(calloutAt(stack, 120, 12, 20, 3)).toBeUndefined();
});

it('moves the original target by the finger displacement in picture units, bounded by all four edges', () => {
  expect(movedTarget(bottom, 30, -20, 120, 200)).toEqual({ x: 0.75, y: 0.4 });
  expect(movedTarget(bottom, -300, 400, 120, 200)).toEqual({ x: 0, y: 1 });
  expect(movedTarget(bottom, 300, -400, 120, 200)).toEqual({ x: 1, y: 0 });
});
