import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { expoDb } from './client';

export type VaultPairing = { id: string; server: string; expiresAt: number };
type Grant = Omit<VaultPairing, 'id'> & { token: string };

const PREFIX = 'vault.pairing.';
const REDEEMED = 'vault.lastRedeemedLink';

/** Android may replay its launch intent after process death. Only a one-way digest is remembered. */
export async function vaultPairingReceipt(server: string, code: string): Promise<string> {
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([server, code]));
}

export function wasLastVaultPairing(receipt: string): boolean {
  return (
    expoDb.getFirstSync<{ value: string }>(
      'SELECT value FROM local_settings WHERE key = ?',
      REDEEMED,
    )?.value === receipt
  );
}
const listeners = new Set<() => void>();
let pending = Promise.resolve();

/** SecureStore is asynchronous. Serialize access so a late read or removal cannot revive a grant. */
function inOrder<T>(run: () => Promise<T>): Promise<T> {
  const result = pending.then(run);
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
}

/** Re-read listVaultPairings when notified, when the picker opens, and when an expiry passes. */
export function subscribeVaultPairings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of listeners) listener();
}

function rows() {
  return expoDb.getAllSync<{ key: string; value: string }>(
    'SELECT key, value FROM local_settings WHERE key GLOB ? ORDER BY key',
    PREFIX + '*',
  );
}

function liveExpiry(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Number.isFinite(new Date(value * 1000).getTime()) &&
    value > Date.now() / 1000
  );
}

function metadata(row: { key: string; value: string }): VaultPairing | null {
  try {
    const item = JSON.parse(row.value);
    if (typeof item?.server === 'string' && liveExpiry(item.expiresAt)) {
      return { id: row.key.slice(PREFIX.length), server: item.server, expiresAt: item.expiresAt };
    }
  } catch {
    // A staged or retired entry only identifies a key to clean up.
  }
  return null;
}

export function listVaultPairings(): VaultPairing[] {
  return rows().flatMap((row) => metadata(row) ?? []);
}

async function deleteKey(key: string) {
  await SecureStore.deleteItemAsync(key);
  expoDb.runSync('DELETE FROM local_settings WHERE key = ?', key);
}

/** Reap expired grants and interrupted writes. A locked keychain leaves the marker for another try. */
export function cleanVaultPairings(): Promise<void> {
  return inOrder(async () => {
    for (const row of rows()) {
      if (!metadata(row)) await deleteKey(row.key).catch(() => {});
    }
  });
}

/** Stage a new key before changing the selected generation. SQLite stores only the server and expiry. */
export function saveVaultPairing(
  grant: Grant,
  signal?: AbortSignal,
  receipt?: string,
): Promise<VaultPairing> {
  return inOrder(async () => {
    const { token, server, expiresAt } = grant;
    const check = () => {
      if (signal?.aborted || !liveExpiry(expiresAt))
        throw new Error('This pairing is no longer available.');
    };
    check();
    const id = randomUUID();
    const key = PREFIX + id;
    expoDb.runSync("INSERT INTO local_settings (key, value) VALUES (?, '')", key);
    const previous = listVaultPairings().filter((p) => p.server === server);
    try {
      await SecureStore.setItemAsync(key, JSON.stringify({ server, expiresAt, token }), {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      check();
      expoDb.withTransactionSync(() => {
        if (receipt && /^[0-9a-f]{64}$/.test(receipt)) {
          expoDb.runSync(
            'INSERT OR REPLACE INTO local_settings (key, value) VALUES (?, ?)',
            REDEEMED,
            receipt,
          );
        }
        for (const old of previous)
          expoDb.runSync("UPDATE local_settings SET value = '' WHERE key = ?", PREFIX + old.id);
        expoDb.runSync(
          'UPDATE local_settings SET value = ? WHERE key = ?',
          JSON.stringify({ server, expiresAt }),
          key,
        );
      });
    } catch (error) {
      await deleteKey(key).catch(() => {});
      throw error;
    }
    notify();
    for (const old of previous) await deleteKey(PREFIX + old.id).catch(() => {});
    return { id, server, expiresAt };
  });
}

/** Local disconnect (including a server refusal) only affects the exact generation that was used. */
export function removeVaultPairing(id: string): Promise<void> {
  return inOrder(async () => {
    const key = PREFIX + id;
    expoDb.runSync("UPDATE local_settings SET value = '' WHERE key = ?", key);
    notify();
    await deleteKey(key);
  });
}

export function getVaultPairing(id: string): Promise<(VaultPairing & { token: string }) | null> {
  return inOrder(async () => {
    const key = PREFIX + id;
    const row = expoDb.getFirstSync<{ key: string; value: string }>(
      'SELECT key, value FROM local_settings WHERE key = ?',
      key,
    );
    if (!row) return null;
    const entry = metadata(row);
    if (entry) {
      // A temporarily unavailable keychain rejects without forgetting the registration.
      const raw = await SecureStore.getItemAsync(key);
      try {
        const grant = JSON.parse(raw ?? 'null');
        if (
          grant?.server === entry.server &&
          grant?.expiresAt === entry.expiresAt &&
          typeof grant.token === 'string' &&
          grant.token &&
          entry.expiresAt > Date.now() / 1000
        )
          return { ...entry, token: grant.token };
      } catch {
        // A damaged keychain record cannot authorize a new upload.
      }
    }
    expoDb.runSync("UPDATE local_settings SET value = '' WHERE key = ?", key);
    notify();
    await deleteKey(key);
    return null;
  });
}
