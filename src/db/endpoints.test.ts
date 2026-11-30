import { beforeEach, expect, it, jest } from '@jest/globals';

import type { EndpointConnection } from '@/core/types/endpoint';
import { db, expoDb } from './client';
import {
  beginEndpointAttachment,
  completeDetach,
  getEndpoint,
  getEndpointGrant,
  importPairedServers,
  listEndpoints,
  listPendingDetaches,
  removeEndpoint,
  renameEndpoint,
  revokeEndpointGrant,
  saveEndpoint,
  setEndpointEnabled,
  setEndpointStatus,
} from './endpoints';
import { uploadDestinations } from './schema';

jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID(),
}));
jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('./client', () => {
  const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join } = jest.requireActual<typeof import('node:path')>('node:path');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  const dir = join(__dirname, '../../drizzle');
  conn.execSync('PRAGMA foreign_keys=ON');
  for (const file of readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()) {
    conn.execSync(readFileSync(join(dir, file), 'utf8'));
  }
  return { expoDb: conn, db: drizzle(conn as never) };
});

const account: EndpointConnection = {
  providerId: 'instagram',
  serviceUrl: '',
  authority: 'https://broker.example',
  ownerId: 'one',
  resourceId: 'asset-1',
  displayName: 'Test Account',
  status: 'connected',
  permissions: ['instagram_basic'],
  lastCheckedAt: 100,
  remoteGrantId: 'opaque-grant',
};
const registered = (server: string): EndpointConnection => ({
  providerId: 'pulsevault',
  serviceUrl: server,
  authority: '',
  ownerId: '',
  resourceId: '',
  displayName: server,
  status: 'link-only',
  permissions: [],
  lastCheckedAt: null,
});

beforeEach(() => {
  for (const table of [
    'endpoints',
    'endpoint_grants',
    'pending_endpoint_detaches',
    'upload_destinations',
    'local_settings',
  ]) {
    expoDb.execSync('DELETE FROM ' + table);
  }
});

it('deduplicates by server including its port and path and preserves preferences on repeated registration', () => {
  const server = 'https://host.example:444/prefix';
  const a = saveEndpoint(registered(server));
  const b = saveEndpoint(registered(server + '/two'));
  renameEndpoint(a.id, '  Office  ');
  setEndpointEnabled(a.id, false);
  expect(saveEndpoint(registered(server))).toMatchObject({
    id: a.id,
    enabled: false,
    nickname: 'Office',
  });
  expect(listEndpoints()).toHaveLength(2);
  removeEndpoint(a.id);
  expect(listEndpoints()).toEqual([b]);
  expect(listPendingDetaches()).toEqual([]);
});

it('backfills valid legacy server addresses once without consuming reservations or recreating removed connections', () => {
  for (const [i, server] of [
    'https://vault.test/base',
    'https://vault.test/base',
    'invalid',
  ].entries()) {
    db.insert(uploadDestinations)
      .values({ id: String(i), server, artifactId: String(i) })
      .run();
  }
  const mapper = jest.fn((server: string) =>
    server.startsWith('https:') ? registered(server) : null,
  );
  importPairedServers(mapper);
  const [one] = listEndpoints();
  expect(mapper).toHaveBeenCalledTimes(2);
  expect(one).toMatchObject({
    status: 'link-only',
    grantId: null,
    lastCheckedAt: null,
    serviceUrl: 'https://vault.test/base',
  });
  removeEndpoint(one.id);
  importPairedServers(mapper);
  expect(listEndpoints()).toHaveLength(0);
  expect(db.select().from(uploadDestinations).all()).toHaveLength(3);
});

it('queues offline removal atomically and preserves the grant of another resource', () => {
  const first = saveEndpoint(account);
  const second = saveEndpoint({ ...account, resourceId: 'asset-2' });
  expect(second.grantId).toBe(first.grantId);
  removeEndpoint(first.id);
  removeEndpoint(first.id);
  expect(getEndpoint(second.id)).toEqual(second);
  expect(getEndpointGrant(second.grantId!)).toMatchObject({
    ownerId: 'one',
    remoteGrantId: account.remoteGrantId,
  });
  const [pending] = listPendingDetaches();
  expect(pending).toMatchObject({
    resourceId: 'asset-1',
    remoteGrantId: 'opaque-grant',
    ownerId: 'one',
    authority: account.authority,
  });
  expect(() => saveEndpoint(account)).toThrow('Finish removing');
  completeDetach(pending.id);
  const readded = saveEndpoint(account);
  removeEndpoint(readded.id);
  completeDetach(pending.id);
  expect(listPendingDetaches()).toHaveLength(1); // late acknowledgement of an older removal
});

it('keeps authorizations isolated by provider, owner and authority, including grant-wide revocation', () => {
  const first = saveEndpoint(account);
  const shared = saveEndpoint({ ...account, resourceId: 'other' });
  const separate = [
    { ...account, ownerId: 'two' },
    { ...account, authority: 'https://other.test' },
    { ...account, providerId: 'future-provider' },
  ].map((input) => saveEndpoint(input));
  revokeEndpointGrant(first.grantId!);
  expect(getEndpointGrant(first.grantId!)).toBeNull();
  for (const row of [first, shared])
    expect(getEndpoint(row.id)).toMatchObject({
      status: 'reconnect',
      permissions: [],
      grantId: null,
    });
  for (const row of separate) expect(getEndpoint(row.id)).toEqual(row);
  removeEndpoint(separate[2].id); // unknown provider is still locally removable
  expect(getEndpoint(separate[2].id)).toBeNull();
});

it('rejects wrong-identity or late results, preserves a working connection and keeps successful check time on errors', () => {
  const first = saveEndpoint(account);
  expect(() =>
    saveEndpoint({ ...account, resourceId: 'switched' }, first.id, first.grantId),
  ).toThrow('endpoint changed');
  expect(() => saveEndpoint({ ...account, ownerId: 'wrong' }, first.id, first.grantId)).toThrow(
    'endpoint changed',
  );
  expect(getEndpoint(first.id)).toEqual(first);
  const refreshed = saveEndpoint(
    { ...account, remoteGrantId: 'replacement' },
    first.id,
    first.grantId,
  );
  expect(() => setEndpointStatus(first.id, 'reconnect', first.grantId)).toThrow('endpoint changed');
  expect(getEndpoint(first.id)).toEqual(refreshed);
  setEndpointStatus(first.id, 'unavailable', refreshed.grantId);
  expect(getEndpoint(first.id)).toMatchObject({ status: 'unavailable', lastCheckedAt: 100 });
  removeEndpoint(first.id);
  expect(() => saveEndpoint(account, first.id)).toThrow('endpoint changed');
  expect(listEndpoints()).toHaveLength(0);
});

it('a failure during registration or local removal preserves the previous endpoint and grant together', () => {
  const existing = saveEndpoint(account);
  expoDb.execSync(
    "CREATE TEMP TRIGGER refuse_endpoint BEFORE UPDATE ON endpoints BEGIN SELECT RAISE(ABORT,'failed'); END",
  );
  try {
    expect(() => saveEndpoint({ ...account, remoteGrantId: 'replacement' }, existing.id)).toThrow();
    expect(getEndpoint(existing.id)).toEqual(existing);
    expect(expoDb.getFirstSync('SELECT count(*) n FROM endpoint_grants')).toEqual({ n: 1 });
  } finally {
    expoDb.execSync('DROP TRIGGER refuse_endpoint');
  }
  expoDb.execSync(
    "CREATE TEMP TRIGGER refuse_detach BEFORE INSERT ON pending_endpoint_detaches BEGIN SELECT RAISE(ABORT,'failed'); END",
  );
  try {
    expect(() => removeEndpoint(existing.id)).toThrow();
    expect(getEndpoint(existing.id)).toEqual(existing);
    expect(listPendingDetaches()).toEqual([]);
  } finally {
    expoDb.execSync('DROP TRIGGER refuse_detach');
  }
});

it('an attach intent survives an interrupted save, and only the matching attempt can consume it', () => {
  const a = beginEndpointAttachment(account, account.remoteGrantId!);
  const other = { ...account, resourceId: 'other' };
  const b = beginEndpointAttachment(other, other.remoteGrantId!);
  expect(a).toEqual(expect.any(String));
  expect(() => saveEndpoint(account, undefined, undefined, b)).toThrow('attempt expired');
  expect(listPendingDetaches()).toHaveLength(2);
  expect(() => saveEndpoint(account, undefined, undefined, a + '-changed')).toThrow(
    'attempt expired',
  );
  const saved = saveEndpoint(account, undefined, undefined, a);
  const retry = beginEndpointAttachment(account, account.remoteGrantId!);
  expect(retry).not.toBe(a);
  expect(saveEndpoint(account, saved.id, saved.grantId, retry)).toEqual(saved);
  expect(listPendingDetaches().map((row) => row.id)).toEqual([b]);
  removeEndpoint(saved.id);
  const removal = listPendingDetaches().find((row) => row.id !== b)!;
  expect(() => saveEndpoint(account, undefined, undefined, removal.id)).toThrow('attempt expired');
});

it('a replacement queues detachment of the old binding while siblings keep using their grant', () => {
  const existing = saveEndpoint(account);
  const shared = saveEndpoint({ ...account, resourceId: 'sibling' });
  const newer = { ...account, remoteGrantId: 'new-grant' };
  const marker = beginEndpointAttachment(newer, newer.remoteGrantId);
  const switched = saveEndpoint(newer, existing.id, existing.grantId, marker);
  expect(switched.grantId).not.toBe(existing.grantId);
  expect(getEndpoint(shared.id)).toEqual(shared);
  expect(listPendingDetaches()).toEqual([
    expect.objectContaining({
      resourceId: existing.resourceId,
      ownerId: account.ownerId,
      remoteGrantId: account.remoteGrantId,
    }),
  ]);
});
