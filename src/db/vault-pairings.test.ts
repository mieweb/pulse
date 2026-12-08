import { beforeEach, expect, it, jest } from '@jest/globals';

import { expoDb } from './client';
import {
  cleanVaultPairings,
  getVaultPairing,
  listVaultPairings,
  removeVaultPairing,
  saveVaultPairing,
  subscribeVaultPairings,
  vaultPairingReceipt,
  wasLastVaultPairing,
} from './vault-pairings';

const mockSecrets = new Map<string, string>();
let mockAfterWrite: (() => void) | undefined;
let mockLocked = false;
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (alg: string, value: string) =>
    jest
      .requireActual<typeof import('node:crypto')>('node:crypto')
      .createHash(alg)
      .update(value)
      .digest('hex'),
  randomUUID: () => jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID(),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => {
    if (mockLocked) throw new Error('Locked');
    return mockSecrets.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    mockSecrets.set(key, value);
    mockAfterWrite?.();
  },
  deleteItemAsync: async (key: string) => {
    if (mockLocked) throw new Error('Locked');
    mockSecrets.delete(key);
  },
}));
jest.mock('./client', () => {
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  return { expoDb: new SQLiteDatabase(':memory:') };
});

const grant = {
  server: 'https://vault.example.org/team',
  token: 'device-secret',
  expiresAt: 2_000_000_000,
};
beforeEach(() => {
  mockAfterWrite = undefined;
  mockLocked = false;
  mockSecrets.clear();
  expoDb.execSync(
    'CREATE TABLE IF NOT EXISTS local_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL); DELETE FROM local_settings;',
  );
});

it('offers a grant repeatedly, never writing its bearer to SQLite or returning it in the list', async () => {
  const listener = jest.fn();
  const unsubscribe = subscribeVaultPairings(listener);
  const saved = await saveVaultPairing(grant);
  expect(listVaultPairings()).toEqual([
    { id: saved.id, server: grant.server, expiresAt: grant.expiresAt },
  ]);
  expect(JSON.stringify(expoDb.getAllSync('SELECT * FROM local_settings'))).not.toContain(
    grant.token,
  );
  for (let i = 0; i < 2; i++)
    expect(await getVaultPairing(saved.id)).toEqual({ id: saved.id, ...grant });
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
  await removeVaultPairing(saved.id);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(await getVaultPairing(saved.id)).toBeNull();
  expect(mockSecrets.size).toBe(0);
});

it('rotates one exact Vault without a stale refusal removing the replacement or another tenant', async () => {
  const other = await saveVaultPairing({ ...grant, server: 'https://vault.example.org/elsewhere' });
  const [first, second] = await Promise.all([
    saveVaultPairing(grant),
    saveVaultPairing({ ...grant, token: 'new-secret' }),
  ]);
  expect(second.id).not.toBe(first.id);
  await removeVaultPairing(first.id);
  expect(await getVaultPairing(second.id)).toEqual({ ...second, token: 'new-secret' });
  expect(await getVaultPairing(other.id)).toEqual({ ...other, token: grant.token });
  expect(listVaultPairings()).toHaveLength(2);
});

it('keeps the previous grant when a newer confirmation is cancelled during its secure write', async () => {
  const old = await saveVaultPairing(grant);
  const controller = new AbortController();
  mockAfterWrite = () => controller.abort();
  await expect(
    saveVaultPairing({ ...grant, token: 'cancelled' }, controller.signal),
  ).rejects.toThrow();
  expect(listVaultPairings()).toEqual([old]);
  expect(mockSecrets.size).toBe(1);
});

it('retains a locked credential, removes missing credentials, and checks their server binding', async () => {
  const first = await saveVaultPairing(grant);
  mockLocked = true;
  await expect(getVaultPairing(first.id)).rejects.toThrow('Locked');
  expect(listVaultPairings()).toEqual([first]);
  mockLocked = false;
  mockSecrets.clear();
  expect(await getVaultPairing(first.id)).toBeNull();
  expect(listVaultPairings()).toEqual([]);
  const second = await saveVaultPairing(grant);
  expoDb.runSync(
    'UPDATE local_settings SET value = ?',
    JSON.stringify({ ...grant, server: 'https://other.example', token: undefined }),
  );
  expect(await getVaultPairing(second.id)).toBeNull();
  expect(mockSecrets.size).toBe(0);
});

it('hides expired keys and sweeps them and interrupted writes even if a cleanup needed a retry', async () => {
  const saved = await saveVaultPairing(grant);
  const abandonedKey = 'vault.pairing.staged';
  expoDb.runSync('INSERT INTO local_settings VALUES (?, ?)', abandonedKey, '');
  mockSecrets.set(abandonedKey, 'abandoned');
  jest.spyOn(Date, 'now').mockReturnValue(grant.expiresAt * 1000);
  try {
    expect(listVaultPairings()).toEqual([]);
    mockLocked = true;
    await cleanVaultPairings();
    expect(mockSecrets.size).toBe(2);
    mockLocked = false;
    await cleanVaultPairings();
    expect(mockSecrets.size).toBe(0);
    expect(await getVaultPairing(saved.id)).toBeNull();
    expect(expoDb.getAllSync('SELECT * FROM local_settings')).toEqual([]);
  } finally {
    jest.restoreAllMocks();
  }
});

it('rejects an unusable date from a response or a restored index', async () => {
  const invalid = { ...grant, expiresAt: Number.MAX_SAFE_INTEGER };
  await expect(saveVaultPairing(invalid)).rejects.toThrow();
  expoDb.runSync(
    "INSERT INTO local_settings VALUES ('vault.pairing.corrupt', ?)",
    JSON.stringify({ server: grant.server, expiresAt: invalid.expiresAt }),
  );
  expect(listVaultPairings()).toEqual([]);
  expect(await getVaultPairing('corrupt')).toBeNull();
});

it('remembers the last successfully redeemed Android launch link without retaining its code or URL', async () => {
  const code = 'q'.repeat(43);
  const receipt = await vaultPairingReceipt(grant.server, code);
  expect(wasLastVaultPairing(receipt)).toBe(false);
  await saveVaultPairing(grant, undefined, receipt);
  expect(wasLastVaultPairing(receipt)).toBe(true);
  expect(wasLastVaultPairing(await vaultPairingReceipt('https://other.example', code))).toBe(false);
  expect(JSON.stringify(expoDb.getAllSync('SELECT * FROM local_settings'))).not.toContain(code);
});
