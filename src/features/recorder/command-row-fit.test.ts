import { describe, expect, it } from '@jest/globals';

import { commandZonesFit } from './command-row-fit';

describe('commandZonesFit', () => {
  it('keeps the three zones on common phone widths at the default text size', () => {
    // Close + gap + Edit = 124 on each side, Tools 86, two gaps and the row padding: 358.
    expect(commandZonesFit(358, 1)).toBe(true);
    expect(commandZonesFit(360, 1)).toBe(true);
    expect(commandZonesFit(375, 1)).toBe(true);
    expect(commandZonesFit(390, 1)).toBe(true);
  });

  it('falls back on narrow screens, where Close would leave the screen', () => {
    expect(commandZonesFit(357, 1)).toBe(false);
    expect(commandZonesFit(320, 1)).toBe(false);
  });

  it('falls back at large text sizes on narrower phones', () => {
    expect(commandZonesFit(375, 1.3)).toBe(false);
    expect(commandZonesFit(384, 1.3)).toBe(false);
    expect(commandZonesFit(430, 1.3)).toBe(true);
  });

  it('stops growing the labels at their 1.3 cap', () => {
    expect(commandZonesFit(430, 3.1)).toBe(commandZonesFit(430, 1.3));
    expect(commandZonesFit(387, 2)).toBe(true);
    expect(commandZonesFit(386, 2)).toBe(false);
  });
});
