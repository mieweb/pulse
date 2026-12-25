import { expect, it, jest } from '@jest/globals';
import type { ConfigContext } from 'expo/config';

import configure from '../../app.config';
import { expo } from '../../app.json';

jest.mock('../../scripts/release-notes', () => ({ collectReleaseNotes: () => null }));
jest.mock('node:child_process', () => ({ execSync: () => '' }));

function settings(nearby: boolean) {
  const previous = process.env.PULSE_NEARBY_IOS;
  try {
    if (nearby) process.env.PULSE_NEARBY_IOS = '1';
    else delete process.env.PULSE_NEARBY_IOS;
    const config = configure({ config: expo } as unknown as ConfigContext);
    const plugins = config.plugins?.map((p) => (typeof p === 'string' ? p : p[0]));
    return { ...config, plugins };
  } finally {
    if (previous === undefined) delete process.env.PULSE_NEARBY_IOS;
    else process.env.PULSE_NEARBY_IOS = previous;
  }
}

it('isolates Pulse Nearby from the normal app, recording group, system controls and links', () => {
  const nearby = settings(true);
  const normal = settings(false);
  expect(nearby.name).toBe('Pulse Nearby Test');
  expect(nearby.ios?.infoPlist?.CFBundleDisplayName).toBe('Pulse Nearby');
  expect(nearby.ios?.bundleIdentifier).toBe('com.mieweb.pulse.nearby.ios');
  expect(nearby.scheme).toBe('pulsenearby');
  expect(nearby.ios?.associatedDomains).toBeUndefined();
  expect(nearby.extra?.linkHost).toBeNull();
  for (const app of [normal, nearby]) {
    expect(app.ios?.infoPlist?.NSBonjourServices).toEqual(
      expect.arrayContaining(['_pulsecam-ptt._tcp', '_pulse-edit._tcp', '_pulse-offer._tcp']),
    );
    expect(app.ios?.entitlements?.['com.apple.developer.wifi-aware']).toEqual([
      'Publish',
      'Subscribe',
    ]);
    expect(app.ios?.infoPlist?.WiFiAwareServices).toEqual({
      '_pulse-nearby._tcp': { Publishable: {}, Subscribable: {} },
    });
  }
  expect(normal.name).toBe('Pulse');
  expect(normal.ios?.bundleIdentifier).toBe('com.mieweb.pulse');
  expect(normal.scheme).toBe('pulsecam');
  expect(normal.ios?.associatedDomains).toEqual(['applinks:mieweb.github.io']);
  for (const name of [
    'react-native-nitro-screen-recorder',
    './plugins/with-broadcast-extension-name',
    './plugins/with-ios-camera-controls',
  ]) {
    expect(normal.plugins).toContain(name);
    expect(nearby.plugins).not.toContain(name);
  }
});
