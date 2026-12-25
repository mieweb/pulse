import { expect, it, jest } from '@jest/globals';

import { expoDb } from './client';
import { listPublishVaults } from './publish-vaults';

jest.mock('./client', () => {
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  return { expoDb: new SQLiteDatabase(':memory:') };
});

it('offers only enabled Vaults when the library has endpoint registrations', () => {
  expect(listPublishVaults()).toEqual([]);
  expoDb.execSync(`
    CREATE TABLE endpoints(id, provider_id, service_url, nickname, display_name, enabled);
    INSERT INTO endpoints VALUES
      ('1', 'pulsevault', 'https://vault.test/pulsevault', 'Work Vault', 'vault.test', 1),
      ('2', 'youtube', '', NULL, 'My channel', 1),
      ('3', 'pulsevault', 'https://old.test', NULL, 'Old Vault', 0);
  `);
  expect(listPublishVaults()).toEqual([
    { server: 'https://vault.test/pulsevault', label: 'Work Vault' },
  ]);
  expoDb.execSync("UPDATE endpoints SET enabled = 0 WHERE id = '1'");
  expect(listPublishVaults()).toEqual([]);
});
