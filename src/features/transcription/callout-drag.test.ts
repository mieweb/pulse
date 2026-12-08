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

it('selects the moving circle and its held position, and skips a target outside the crop', () => {
  const item = {
    ...bottom,
    motion: [
      { ms: 10, x: 0.5, y: 0.5, visible: true },
      { ms: 85, x: 0.2, y: 0.2, visible: true },
      { ms: 215, x: 0.2, y: -0.1, visible: false },
    ],
  };
  const at = (ms: number, x: number, y: number) =>
    calloutAt([item], ms, x, y, 0, undefined, 100, 200);
  expect(at(84, 50, 100)).toBe(item);
  expect(at(85, 50, 100)).toBeUndefined();
  expect(at(85, 20, 40)).toBe(item);
  expect(at(214, 20, 40)).toBe(item);
  expect(at(215, 20, -20)).toBeUndefined();
});

it('passes a tap through a terminally hidden spotlight to a static callout beneath it', () => {
  const spotlight = {
    ...top,
    motion: [
      { ms: 80, x: 0.5, y: 0.5, visible: true },
      { ms: 197.5, x: 0.5, y: 0.5, visible: false },
    ],
  };
  const pick = (ms: number) => calloutAt([bottom, spotlight], ms, 50, 100, 0, top.id, 100, 200);
  expect(pick(197.499)).toBe(spotlight);
  expect(pick(197.5)).toBe(bottom);
});
