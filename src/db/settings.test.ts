import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { expoDb } from './client';
import {
  CAMERA_STABILIZATION_KEY,
  getPlaybackRate,
  getPlayheadSnap,
  getRecorderPrefs,
  setPlaybackRate,
  setSetting,
} from './settings';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-sqlite', () => jest.requireActual('@/test-support/expo-sqlite-node'));
jest.mock('./client', () => {
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync('CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT)');
  return { expoDb: conn, db: drizzle(conn as never) };
});

const LEGACY_STABILIZATION_KEY = 'camera.stabilization';
const mockPlatform = jest.requireMock<{ Platform: { OS: 'ios' | 'android' } }>(
  'react-native',
).Platform;

describe('recorder stabilization', () => {
  beforeEach(() => {
    mockPlatform.OS = 'ios';
    expoDb.execSync('DELETE FROM settings');
  });

  it.each([
    { os: 'ios', expected: 'cinematic' },
    { os: 'android', expected: 'standard' },
  ] as const)('defaults to $expected on $os', async ({ os, expected }) => {
    mockPlatform.OS = os;
    expect((await getRecorderPrefs()).stabilization).toBe(expected);
  });

  it.each(['off', 'unrecognized'])('defaults to High after a legacy %s value', async (mode) => {
    await setSetting(LEGACY_STABILIZATION_KEY, mode);
    expect((await getRecorderPrefs()).stabilization).toBe('cinematic');
    expect((await getRecorderPrefs()).stabilization).toBe('cinematic');
  });

  it.each(['standard', 'cinematic', 'auto'])('keeps a legacy %s choice', async (mode) => {
    await setSetting(LEGACY_STABILIZATION_KEY, mode);
    expect((await getRecorderPrefs()).stabilization).toBe(mode);
  });

  it('uses the platform default when both saved values are invalid', async () => {
    await setSetting(LEGACY_STABILIZATION_KEY, 'unrecognized');
    await setSetting(CAMERA_STABILIZATION_KEY, 'unrecognized');
    expect((await getRecorderPrefs()).stabilization).toBe('cinematic');
  });

  it('uses a valid enabled legacy choice if the newer value is invalid', async () => {
    await setSetting(LEGACY_STABILIZATION_KEY, 'auto');
    await setSetting(CAMERA_STABILIZATION_KEY, 'unrecognized');
    expect((await getRecorderPrefs()).stabilization).toBe('auto');
  });

  it.each(['off', 'standard', 'cinematic', 'auto'])('prefers a new %s choice', async (mode) => {
    await setSetting(LEGACY_STABILIZATION_KEY, 'auto');
    await setSetting(CAMERA_STABILIZATION_KEY, mode);
    expect((await getRecorderPrefs()).stabilization).toBe(mode);
  });

  it.each([LEGACY_STABILIZATION_KEY, CAMERA_STABILIZATION_KEY])(
    'uses standard when %s asks for cinematic on Android',
    async (key) => {
      mockPlatform.OS = 'android';
      await setSetting(key, 'cinematic');
      expect((await getRecorderPrefs()).stabilization).toBe('standard');
    },
  );
});

describe('preview playback preference', () => {
  beforeEach(() => {
    expoDb.execSync('DELETE FROM settings');
  });

  it('defaults to normal speed and persists custom rates without affecting Snap', async () => {
    expect(getPlaybackRate()).toBe(1);
    await setSetting('editor.playheadSnap', 'false');
    await setPlaybackRate(1.37);
    expect(getPlaybackRate()).toBe(1.37);
    await setPlaybackRate(0.75);
    expect(getPlaybackRate()).toBe(0.75);
    expect(getPlayheadSnap()).toBe(false);
  });

  it.each(['NaN', '0', '3.01', '2x', '1.0.0'])('ignores invalid stored rate %s', async (text) => {
    await setSetting('editor.playbackRate', text);
    expect(getPlaybackRate()).toBe(1);
  });
});
