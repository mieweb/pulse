import { describe, expect, it } from '@jest/globals';

import { aiEditingEnabled } from './feature-flag';

describe('AI editing availability', () => {
  it('defaults on for iOS, with an explicit build opt-out', () => {
    expect(aiEditingEnabled('ios')).toBe(true);
    expect(aiEditingEnabled('ios', true)).toBe(true);
    expect(aiEditingEnabled('ios', false)).toBe(false);
  });

  it.each(['android', 'web'])('stays unavailable on %s', (platform) => {
    expect(aiEditingEnabled(platform)).toBe(false);
    expect(aiEditingEnabled(platform, true)).toBe(false);
  });
});
