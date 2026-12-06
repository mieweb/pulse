import { expect, it } from '@jest/globals';

import { shouldShowIOSSetupTip } from './reminder';

const now = Date.UTC(2026, 11, 6);

it('offers setup when no decision is saved', () => {
  expect(shouldShowIOSSetupTip(undefined, now)).toBe(true);
  expect(shouldShowIOSSetupTip(null, now)).toBe(true);
});

it.each(['complete', 'viewed'])('keeps the tip retired for a saved %s', (saved) => {
  expect(shouldShowIOSSetupTip(saved, now)).toBe(false);
});

it('honors a legacy snooze until its original deadline', () => {
  const saved = String(now);
  expect(shouldShowIOSSetupTip(saved, now - 1)).toBe(false);
  expect(shouldShowIOSSetupTip(saved, now)).toBe(true);
  expect(shouldShowIOSSetupTip(saved, now + 1)).toBe(true);
});
