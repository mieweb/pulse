import { describe, expect, it, jest } from '@jest/globals';

import { cropHeaderStacked } from './crop-header-fit';

jest.mock('@/constants/theme', () => ({ MaxTextScale: 1.79 }));

describe('crop header fit', () => {
  it('keeps Cancel, Crop and Done on one line at default text sizes', () => {
    expect(cropHeaderStacked(320, 1)).toBe(false);
    expect(cropHeaderStacked(390, 1)).toBe(false);
    expect(cropHeaderStacked(412, 1)).toBe(false);
  });

  it('puts the title under Cancel and Done on a narrow screen at the largest font', () => {
    // 320 dp (Android display size Largest) at font scale 2.0.
    expect(cropHeaderStacked(320, 2)).toBe(true);
    expect(cropHeaderStacked(360, 2)).toBe(true);
  });

  it('caps the text scale at the app text ceiling', () => {
    // iOS AX5 (3.57x) draws this text at 1.79x, so a 390 pt phone keeps one line.
    expect(cropHeaderStacked(390, 3.57)).toBe(false);
    expect(cropHeaderStacked(390, 3.57)).toBe(cropHeaderStacked(390, 1.79));
    expect(cropHeaderStacked(412, 2)).toBe(false);
  });
});
