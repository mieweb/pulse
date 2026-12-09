import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { expoDb } from './client';
import { CAMERA_STABILIZATION_KEY, getRecorderPrefs, setSetting } from './settings';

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

describe('recorder stabilization', () => {
  beforeEach(() => expoDb.execSync('DELETE FROM settings'));

  it('starts with standard stabilization for an unset preference', async () => {
    expect((await getRecorderPrefs()).stabilization).toBe('standard');
  });

  it('uses standard stabilization for an unrecognized saved value', async () => {
    await setSetting(CAMERA_STABILIZATION_KEY, 'unrecognized');
    expect((await getRecorderPrefs()).stabilization).toBe('standard');
  });

  it.each(['off', 'standard', 'cinematic', 'auto'])('keeps a saved %s mode', async (mode) => {
    await setSetting(CAMERA_STABILIZATION_KEY, mode);
    expect((await getRecorderPrefs()).stabilization).toBe(mode);
  });
});
