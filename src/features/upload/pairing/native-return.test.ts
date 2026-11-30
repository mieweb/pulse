import { describe, expect, it } from '@jest/globals';

import { readNativeReturnUrl } from './native-return';

const SERVER = 'https://vault.example.org/pulsevault';
const RELEASE = 'timehuddle://open';
const BRANCH = 'timehuddle-dev-feat-worktree-dev-runtime-fd5822ff53://open';

describe('TimeHuddle native returns', () => {
  it.each([
    [RELEASE, '/app/tickets/0cd45f2c7a285beb0472990a?team=Team_1'],
    [BRANCH, '/app/tickets/new/pending-123?team=Team_1'],
    [BRANCH, '/app/summaries/shift_345'],
  ])('keeps the exact build and workflow address %s%s', (origin, route) => {
    const url = origin + route;
    expect(readNativeReturnUrl(url, SERVER)).toBe(url);
    expect(readNativeReturnUrl(url, 'http://127.0.0.1:4100/pulsevault')).toBe(url);
  });

  it.each([
    'timehuddle-dev-other://open/app/tickets/abc',
    'timehuddle-dev--abc-1234567890://open/app/tickets/abc',
    'timehuddle-other://open/app/tickets/abc',
    'https://open/app/tickets/abc',
    'timehuddle://auth/app/tickets/abc',
    'timehuddle://user@open/app/tickets/abc',
    'timehuddle://open:42/app/tickets/abc',
    RELEASE + '/app/tickets/new',
    RELEASE + '/app/tickets/new?team=example',
    RELEASE + '/app/summaries',
    RELEASE + '/app/admin',
    RELEASE + '/app/tickets/.',
    RELEASE + '/app/tickets/abc/../def',
    RELEASE + '/app/tickets/a%2Fb',
    RELEASE + '/app/tickets/a%3Ftoken=abc',
    RELEASE + '/app/tickets/abc?team=a&team=b',
    RELEASE + '/app/tickets/abc?team=a&search=text',
    RELEASE + '/app/tickets/abc?token=capability',
    RELEASE + '/app/tickets/abc?team=token.signature',
    RELEASE + '/app/tickets/abc#session=xx',
    RELEASE + '/app/tickets/abc\n',
    RELEASE + '/app/tickets/\u202eabc',
    RELEASE + '/app/tickets/' + 'a'.repeat(513),
  ])('drops an unregistered or ambiguous target %j', (raw) => {
    expect(readNativeReturnUrl(raw, SERVER)).toBeNull();
  });

  it.each([
    'https://user@vault.example.org/pulsevault',
    'https://%76ault.example.org/pulsevault',
    'https://vault.example.org/pulsevault#',
    'https://vault.example.org/pulsevault?session=private',
    'http://public.example.org/pulsevault',
    'https:vault.example.org/pulsevault',
  ])('refuses a callback registration under the server base %j', (server) => {
    expect(readNativeReturnUrl(RELEASE + '/app/tickets/abc', server)).toBeNull();
  });
});
