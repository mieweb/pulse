import { expect, it } from '@jest/globals';

import { quickCaptureTipProgress } from './reminder';

const now = Date.UTC(2026, 11, 6);
const pending = { completed: false, expandByDefault: true };
const quiet = { completed: false, expandByDefault: false };
const done = { completed: true, expandByDefault: false };

it('shows an unfinished tip when no setup has been confirmed', () => {
  expect(quickCaptureTipProgress(undefined, false, now)).toEqual(pending);
  expect(quickCaptureTipProgress(undefined, null, now)).toEqual(pending);
});

it('checks off a finished guide or a configured shortcut', () => {
  expect(quickCaptureTipProgress('complete', null, now)).toEqual(done);
  expect(quickCaptureTipProgress(undefined, true, now)).toEqual(done);
  expect(quickCaptureTipProgress('viewed', true, now)).toEqual(done);
});

it('keeps an old visit or active snooze collapsed without checking off the tip', () => {
  expect(quickCaptureTipProgress('viewed', false, now)).toEqual(quiet);
  expect(quickCaptureTipProgress(String(now), false, now - 1)).toEqual(quiet);
  expect(quickCaptureTipProgress(String(now), false, now)).toEqual(pending);
});
