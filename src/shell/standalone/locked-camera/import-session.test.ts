import { afterAll, beforeAll, beforeEach, expect, it, jest } from '@jest/globals';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';

import migrations from '../../../../drizzle/migrations';
import { db, expoDb } from '@/db/client';
import { env } from '@/test-support/expo-fs-node';
import { conformToContract } from '@/utils/contract-gate';
import { getDurationMs } from '@/utils/video';
import { importLockedSession } from './import-session';

jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('@/db/client', () => {
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const expoDb = new SQLiteDatabase(':memory:');
  return { expoDb, db: drizzle(expoDb as never) };
});
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('expo-crypto', () => ({}));
jest.mock('@/db/secure-token', () => ({}));
jest.mock('@/features/recorder/recorder-format', () => ({ getRecorderFormat: async () => ({}) }));
jest.mock('@/utils/contract-gate', () => ({ conformToContract: jest.fn(async () => null) }));
jest.mock('@/utils/video', () => ({
  getDurationMs: jest.fn(async () => 1000),
  generateThumbnailFile: async () => false,
}));

const root = mkdtempSync(join(tmpdir(), 'pulse-locked-capture-'));
const session = join(root, 'session');
const first = '00000000-0000-4000-b000-000000000001';
const second = '00000000-0000-4000-b000-000000000002';
const names = [`1700000000000-${first}.mov`, `1700000001234-${second}.mov`];
const run = (ack: (url: string, files: string[]) => Promise<void>) =>
  importLockedSession(session, ack, new AbortController().signal);

beforeAll(async () => {
  env.docDir = join(root, 'Documents');
  await migrate(db, migrations);
});

beforeEach(() => {
  expoDb.execSync('DELETE FROM segments; DELETE FROM drafts; DELETE FROM local_settings;');
  rmSync(session, { recursive: true, force: true });
  mkdirSync(session);
  for (const name of [...names].reverse()) writeFileSync(join(session, name), name);
  jest.mocked(getDurationMs).mockResolvedValue(1000);
  jest.mocked(conformToContract).mockResolvedValue(null);
});

afterAll(() => {
  expoDb.closeSync();
  rmSync(root, { recursive: true, force: true });
});

it('keeps the source through staging failures and acknowledges a committed session exactly once', async () => {
  const ack = jest.fn(async (_url: string, _files: string[]) => {});
  jest.mocked(getDurationMs).mockResolvedValueOnce(1000).mockResolvedValueOnce(0);
  await expect(run(ack)).rejects.toThrow('No readable picture');
  expect(ack).not.toHaveBeenCalled();
  expect(expoDb.getAllSync('SELECT id FROM drafts')).toEqual([]);
  expect(expoDb.getAllSync('SELECT key FROM local_settings')).toEqual([]);

  ack.mockRejectedValueOnce(new Error('iOS busy'));
  await expect(run(ack)).rejects.toThrow('iOS busy');
  expect(ack).toHaveBeenCalledWith(session, names);
  expect(expoDb.getAllSync('SELECT id, last_clip_number FROM drafts')).toEqual([
    { id: first, last_clip_number: 2 },
  ]);
  const rows = expoDb.getAllSync<{ id: string; original_filename: string }>(
    'SELECT id, original_filename FROM segments ORDER BY sort_order',
  );
  expect(rows.map((row) => row.id)).toEqual([first, second]);
  expect(rows.map((row) => readFileSync(join(env.docDir, row.original_filename), 'utf8'))).toEqual(
    names,
  );

  // Deleting an already-imported draft before the retry must not resurrect it.
  expoDb.execSync('DELETE FROM drafts');
  await expect(run(ack)).resolves.toBe(0);
  expect(expoDb.getAllSync('SELECT id FROM drafts')).toEqual([]);
  expect(expoDb.getAllSync('SELECT key FROM local_settings')).toEqual([]);
});

it('recovers a pending beta take after upgrade without recreating a previously deleted draft', async () => {
  // The beta imported the first take, the user deleted its draft, and the second take
  // was still in the interrupted writer's folder when the app updated.
  expoDb.runSync('INSERT INTO local_settings (key, value) VALUES (?, ?)', [
    `lockedCamera.${first}`,
    JSON.stringify([first]),
  ]);
  mkdirSync(join(session, 'Recording'));
  renameSync(join(session, names[1]), join(session, 'Recording', names[1]));
  const ack = jest.fn(async (_url: string, _files: string[]) => {});

  await expect(run(ack)).resolves.toBe(1);
  expect(expoDb.getAllSync('SELECT id FROM drafts')).toEqual([{ id: second }]);
  expect(expoDb.getAllSync('SELECT id FROM segments')).toEqual([{ id: second }]);
  expect(ack.mock.calls[0][1].sort()).toEqual(
    [names[0], 'Recording', `Recording/${names[1]}`].sort(),
  );
  expect(expoDb.getAllSync('SELECT key FROM local_settings')).toEqual([]);
});

it.each(['zero duration', 'failed probe', 'failed conversion'])(
  'retains an interrupted take with %s and imports its playable siblings',
  async (failure) => {
    const interrupted = join(session, 'Recording');
    mkdirSync(interrupted);
    renameSync(join(session, names[1]), join(interrupted, names[1]));
    if (failure === 'zero duration')
      jest.mocked(getDurationMs).mockResolvedValueOnce(1000).mockResolvedValueOnce(0);
    else if (failure === 'failed probe')
      jest
        .mocked(getDurationMs)
        .mockResolvedValueOnce(1000)
        .mockRejectedValueOnce(new Error('probe failed'));
    else
      jest
        .mocked(conformToContract)
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('decoder stopped'));
    const ack = jest.fn(async (_url: string, _files: string[]) => {});
    await expect(run(ack)).rejects.toThrow('interrupted');
    expect(expoDb.getAllSync('SELECT id FROM segments')).toEqual([{ id: first }]);
    expect(ack).not.toHaveBeenCalled();
    jest.mocked(getDurationMs).mockResolvedValue(1500);
    await expect(run(ack)).resolves.toBe(1);
    expect(expoDb.getAllSync('SELECT id FROM segments ORDER BY added_at')).toEqual([
      { id: first },
      { id: second },
    ]);
    expect(ack.mock.calls[0][1].sort()).toEqual(
      [names[0], 'Recording', `Recording/${names[1]}`].sort(),
    );
  },
);
