import { expect, it, jest } from '@jest/globals';
import type { ConfigContext } from 'expo/config';

import configure from '../../app.config';
import { expo } from '../../app.json';
import { pairingLinkParams } from '@/features/upload/pairing/deep-link';
import { isPlayerLink } from '@/features/upload/pairing/player-link';

jest.mock('../../scripts/release-notes', () => ({ collectReleaseNotes: () => null }));
jest.mock('node:child_process', () => ({ execSync: () => '' }));

it('claims exact Android links for pairing and playback while leaving downloads in the browser', () => {
  const config = configure({ config: expo } as unknown as ConfigContext);
  const host = 'mieweb.github.io';
  const filters = config.android?.intentFilters ?? [];
  expect(filters).toMatchObject([{ action: 'VIEW', autoVerify: true }]);
  const links = filters.flatMap((filter) => filter.data ?? []);
  expect(links.map((link) => link.path).sort()).toEqual([
    '/pulse/open',
    '/pulse/open/',
    '/pulse/player',
    '/pulse/watch',
  ]);
  for (const link of links) {
    expect(link).toEqual({ scheme: 'https', host, path: link.path });
    const url = `https://${host}${link.path}#fragment`;
    expect(isPlayerLink(url, host) || pairingLinkParams(url, host) !== null).toBe(true);
  }
});
