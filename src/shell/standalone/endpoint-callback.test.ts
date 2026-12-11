import { expect, it, jest } from '@jest/globals';
import { redirectSystemPath } from '@/app/+native-intent';
import { pairingLinkParams } from '@/features/upload/pairing/deep-link';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('@/features/upload/pairing/link-host', () => ({ LINK_HOST: 'links.example' }));
Object.assign(globalThis, { __DEV__: false });

it('reserves the auth namespace before upload deduplication, even for a late or malformed return', () => {
  for (const path of [
    'pulsecam://auth/instagram?state=s&result=r',
    'pulsecam://auth/instagram?v=1&artifactId=x',
    'pulsecam://auth/unknown',
    'com.googleusercontent.apps.123-abc:/oauthredirect?state=s&code=c',
    'com.googleusercontent.apps.123-abc:/oauthredirect?error=access_denied',
  ]) {
    expect(pairingLinkParams(path, 'links.example')).toBeNull();
    expect(redirectSystemPath({ path, initial: true })).toBe('/endpoints');
    expect(redirectSystemPath({ path, initial: false })).toBeNull();
  }
  expect(redirectSystemPath({ path: 'pulsecam://?v=1', initial: true })).toBe('/');
});
