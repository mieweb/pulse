import { describe, expect, it } from '@jest/globals';

import { commandRowLayout } from './command-row-fit';

describe('commandRowLayout', () => {
  it('keeps the three zones on common phone widths at the default text size', () => {
    // Close + gap + Edit = 124 on each side, Tools 86, two gaps and the row padding: 358.
    expect(commandRowLayout(358, 1)).toBe('zones');
    expect(commandRowLayout(360, 1)).toBe('zones');
    expect(commandRowLayout(375, 1)).toBe('zones');
    expect(commandRowLayout(390, 1)).toBe('zones');
  });

  it('falls back to one group on narrow screens, where Close would leave the screen', () => {
    expect(commandRowLayout(357, 1)).toBe('group');
    expect(commandRowLayout(320, 1)).toBe('group');
  });

  it('falls back to one group at large text sizes on narrower phones', () => {
    expect(commandRowLayout(375, 1.3)).toBe('group');
    expect(commandRowLayout(384, 1.3)).toBe('group');
    expect(commandRowLayout(430, 1.3)).toBe('zones');
  });

  it('stops growing the labels at their 1.3 cap', () => {
    expect(commandRowLayout(430, 3.1)).toBe(commandRowLayout(430, 1.3));
    expect(commandRowLayout(387, 2)).toBe('zones');
    expect(commandRowLayout(386, 2)).toBe('group');
  });

  it('narrows the buttons where the group would wrap: 320 dp at the largest text size', () => {
    // Close 44, Edit 84.4, Tools 97.4, Export 90.4, three gaps and the row padding: 344.2.
    expect(commandRowLayout(345, 1.3)).toBe('group');
    expect(commandRowLayout(344, 1.3)).toBe('narrow');
    expect(commandRowLayout(320, 2)).toBe('narrow');
  });
});
