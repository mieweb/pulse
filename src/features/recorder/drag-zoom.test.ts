import { expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';

import { worklet, workletPath } from '../../../scripts/gen-recorder-zoom';
import { dragZoom } from './drag-zoom.gen';

it('ships the worklet generated alongside the Swift shutter curve', () => {
  expect(readFileSync(workletPath, 'utf8')).toBe(worklet);
});

it('zooms from the factor at the start of a hold, in either direction, within the active lens bounds', () => {
  expect(dragZoom(2, 0, 0.5, 16)).toBe(2);
  expect(dragZoom(2, -180, 0.5, 16)).toBe(4);
  expect(dragZoom(2, -90, 0.5, 16)).toBeCloseTo(Math.sqrt(8));
  expect(dragZoom(2, 180, 0.5, 16)).toBe(1);
  expect(dragZoom(1, 2000, 0.5, 16)).toBe(0.5);
  expect(dragZoom(2, -2000, 1, 4)).toBe(4);
});
