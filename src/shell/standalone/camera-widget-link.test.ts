import { beforeEach, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { router } from 'expo-router';

import { redirectSystemPath } from '@/app/+native-intent';
import { clearNearbyLink, getNearbyLink } from '@/features/collab/invitation-link';
import { pairingLinkParams } from '@/features/upload/pairing/deep-link';
import { clearPlayback, playbackUrl } from '@/features/upload/pairing/player-link';
import { openRecorderFromControl } from './navigation';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { navigate: jest.fn() } }));
jest.mock('@/features/upload/pairing/link-host', () => ({ LINK_HOST: 'links.example.org' }));

const widget = 'pulsecam:///recorder';
const requestLaunch = jest.fn(async () => {});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireOptionalNativeModule).mockReturnValue({ requestLaunch });
});

it('resolves the active capture project on a cold widget launch, outside pairing and home onboarding', () => {
  expect(redirectSystemPath({ path: widget, initial: true })).toBe('/capture-beat');
  expect(pairingLinkParams(widget)).toBeNull();
  expect(requestLaunch).not.toHaveBeenCalled();
});

it('sends warm taps to the control listener and preserves the visible recorder', async () => {
  let pathname = '/editor';
  requestLaunch.mockImplementation(async () => openRecorderFromControl(pathname));
  await expect(redirectSystemPath({ path: widget, initial: false })).resolves.toBeNull();
  expect(router.navigate).toHaveBeenCalledWith('/capture-beat');
  // usePathname excludes query parameters, including a visible recorder's draftId and anchor.
  pathname = '/recorder';
  await expect(redirectSystemPath({ path: widget, initial: false })).resolves.toBeNull();
  expect(router.navigate).toHaveBeenCalledTimes(1);
});

it('preserves existing custom-scheme and universal pairing links, including legacy paths', () => {
  Object.assign(globalThis, { __DEV__: false });
  for (const path of [
    'pulsecam://?v=1',
    'pulsecam:///recorder?v=1',
    'https://links.example.org/pulse/open#v=1',
  ]) {
    expect(pairingLinkParams(path, 'links.example.org')).toBe('v=1');
    expect(redirectSystemPath({ path, initial: true })).toBe('/');
    expect(redirectSystemPath({ path, initial: false })).toBeNull();
  }
  expect(requestLaunch).not.toHaveBeenCalled();
});

it('opens setup topics without offering to pair a server', () => {
  Object.assign(globalThis, { __DEV__: false });
  for (const path of ['pulsecam:///ios-setup', 'pulsecam:///ios-setup?topic=screen-recording']) {
    expect(pairingLinkParams(path)).toBeNull();
    expect(redirectSystemPath({ path, initial: true })).toBe(path);
    expect(redirectSystemPath({ path, initial: false })).toBe(path);
  }
  expect(pairingLinkParams('pulsecam:///ios-setup?v=1')).toBe('v=1');
});

it('keeps private collaboration links out of routes and upload pairing on cold and warm launches', () => {
  let previous = getNearbyLink();
  for (const path of ['pulsecam://nearby#private', 'pulsenearby://nearby#private']) {
    for (const initial of [true, false]) {
      expect(redirectSystemPath({ path, initial })).toBe('/join-pulse');
      expect(pairingLinkParams(path)).toBeNull();
      expect(getNearbyLink()?.code).toBe(path);
    }
    clearNearbyLink(previous);
    expect(getNearbyLink()?.code).toBe(path);
    previous = getNearbyLink();
  }
  clearNearbyLink(previous);
  expect(getNearbyLink()).toBeNull();
});

it('opens the MP4 page’s exact example link on cold and warm launches without pairing', () => {
  Object.assign(globalThis, { __DEV__: false });
  const page = readFileSync(resolve(__dirname, '../../../pages/mp4-format.html'), 'utf8');
  const path = 'pulsecam:///mp4-example';
  expect(page).toContain(`href="${path}"`);
  expect(pairingLinkParams(path)).toBeNull();
  expect(redirectSystemPath({ path, initial: true })).toBe(path);
  expect(redirectSystemPath({ path, initial: false })).toBe(path);
  expect(pairingLinkParams(`${path}?v=1`)).toBe('v=1');
});

it('keeps player links out of pairing and their credentials out of navigation on cold and warm starts', () => {
  const id = '10203040-0102-0304-0506-0123456789ab';
  const host = 'links.example.org';
  let previous: string | undefined;
  for (const initial of [true, false]) {
    for (const base of [
      'pulsecam:///player',
      'pulsecam:///watch',
      `https://${host}/pulse/player`,
      `https://${host}/pulse/watch`,
    ]) {
      const path = `${base}#id=${id}&token=view-only`;
      expect(pairingLinkParams(path, host)).toBeNull();
      const route = redirectSystemPath({ path, initial });
      expect(route).toMatch(/^\/player\?request=\d+$/);
      const request = String(route).split('=')[1];
      expect(request).not.toBe(previous);
      clearPlayback(previous);
      expect(playbackUrl(request)).toBe(
        `https://pulse.os.mieweb.org/pulsevault/artifacts/${id}?token=view-only`,
      );
      previous = request;
    }
  }
  clearPlayback(previous);
  expect(playbackUrl(previous)).toBeNull();
});

it.each(['player', 'watch'])(
  'ignores supplied media hosts and stale requests on /%s',
  (routeName) => {
    const path = `pulsecam:///${routeName}?request=1&url=https://example.org/video`;
    expect(pairingLinkParams(path)).toBeNull();
    const route = redirectSystemPath({ path, initial: false });
    expect(route).toMatch(/^\/player\?request=\d+$/);
    expect(playbackUrl(String(route).split('=')[1])).toBeNull();
  },
);
