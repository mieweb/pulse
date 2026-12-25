import { describe, expect, it } from '@jest/globals';

import { aiEditingEnabled } from './feature-flag';

describe('AI editing availability', () => {
  it.each(['ios', 'android'])('defaults on for %s, with an explicit build opt-out', (platform) => {
    expect(aiEditingEnabled(platform)).toBe(true);
    expect(aiEditingEnabled(platform, true)).toBe(true);
    expect(aiEditingEnabled(platform, false)).toBe(false);
  });

  it.each(['web', 'unknown'])('stays unavailable on %s', (platform) => {
    expect(aiEditingEnabled(platform)).toBe(false);
    expect(aiEditingEnabled(platform, true)).toBe(false);
  });
});
