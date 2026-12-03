import { beforeEach, expect, it, jest } from '@jest/globals';
import { requireOptionalNativeModule } from 'expo';
import { router } from 'expo-router';

import { redirectSystemPath } from '@/app/+native-intent';
import { pairingLinkParams } from '@/features/upload/pairing/deep-link';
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
