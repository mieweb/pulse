import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

import { expoDb } from '@/db/client';
import {
  getEndpointGrant,
  importPairedServers,
  listEndpoints,
  listPendingDetaches,
} from '@/db/endpoints';
import { instagramBrokerFixture } from '@/test-support/instagram-broker';
import type { ManagedEndpoint } from './manager-contract';
import { createEndpointManager } from './endpoint-manager-service';
import { instagramProvider } from './instagram-provider';
import { InstagramError, type InstagramClient, type InstagramConnection } from './social/instagram';
import { pulseVaultProvider } from './pulsevault';
import { pulseVaultRegistration } from './pulsevault-registration';

jest.mock('./social/instagram-runtime', () => ({ instagramClient: null }));
jest.mock('@/features/upload/pairing/link-host', () => ({ LINK_HOST: 'mieweb.github.io' }));
jest.mock('@/features/upload/pairing/pair-confirmed-link', () => ({
  pairConfirmedLink: jest.fn(),
}));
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
jest.mock('@/db/client', () => {
  const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync(
    'PRAGMA foreign_keys=ON; CREATE TABLE local_settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE upload_destinations(server TEXT);',
  );
  conn.execSync(
    readFileSync(require.resolve('../../../drizzle/0028_endpoint_manager.sql'), 'utf8'),
  );
  return { expoDb: conn, db: drizzle(conn as never) };
});
const fresh = () => new AbortController().signal;
const offered: InstagramConnection = {
  ownerId: 'owner',
  grantId: 'grant',
  permissions: ['instagram_basic'],
  resources: [
    { id: 'a', displayName: 'Team' },
    { id: 'b', displayName: 'Work' },
  ],
};
function setup() {
  let owner: string | null = 'owner';
  const client = {
    baseUrl: 'https://accounts.example/pulse',
    owner: async () => owner,
    signIn: async () => {
      owner = 'owner';
    },
    signOut: async () => {
      owner = null;
    },
    connect: jest.fn<InstagramClient['connect']>().mockResolvedValue(offered),
    attach: jest.fn<InstagramClient['attach']>().mockResolvedValue(offered),
    check: jest.fn<InstagramClient['check']>().mockResolvedValue(offered),
    detach: jest.fn<InstagramClient['detach']>().mockResolvedValue(undefined),
    revoke: jest.fn<InstagramClient['revoke']>().mockResolvedValue(undefined),
  };
  const manager = createEndpointManager([instagramProvider(client), pulseVaultProvider]);
  async function add(id: string) {
    const choices = await manager.prepare('instagram', '').connect(fresh());
    return choices.save(id, fresh());
  }
  return { manager, client, add };
}
function setupWithBroker() {
  const { client, close } = instagramBrokerFixture();
  const manager = createEndpointManager([instagramProvider(client)]);
  async function select(id: string, previous?: ManagedEndpoint, signal = fresh()) {
    const choices = await manager.prepare('instagram', '', previous).connect(signal);
    return choices.save(id, signal);
  }
  return { client, close, manager, select };
}
beforeEach(() => {
  expoDb.execSync(
    'DELETE FROM endpoints; DELETE FROM endpoint_grants; DELETE FROM pending_endpoint_detaches; DELETE FROM local_settings; DELETE FROM upload_destinations;',
  );
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('reads only once-paired service addresses and keeps ports and paths without retaining credentials', async () => {
  const { manager } = setup();
  for (const server of [
    'https://vault.example:443/a',
    'https://vault.example/b',
    'https://vault.example?token=bad',
    'https://u:p@vault.example',
  ])
    expoDb.runSync('INSERT INTO upload_destinations VALUES (?)', server);
  importPairedServers((server) => pulseVaultRegistration(server, null));
  const rows = await manager.list();
  expect(rows.map((r) => r.serviceUrl)).toEqual([
    'https://vault.example/a',
    'https://vault.example/b',
  ]);
  await manager.remove(rows[0], fresh());
  expect(await manager.list()).toHaveLength(1);
  expect(expoDb.getFirstSync('SELECT COUNT(*) AS n FROM upload_destinations')).toEqual({ n: 4 });
});
it('checks only after consent and never treats protocol compatibility as account login', async () => {
  const ask = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      new Response(JSON.stringify({ minSupportedVersion: 1, maxSupportedVersion: 2 })),
    );
  const { manager } = setup();
  const review = manager.prepare('pulsevault', 'https://vault.example/prefix');
  expect(ask).not.toHaveBeenCalled();
  const choices = await review.connect(fresh());
  const row = await choices.save(choices.resources[0].id, fresh());
  expect(row).toMatchObject({
    status: 'link-only',
    serviceUrl: 'https://vault.example/prefix',
    grantId: null,
  });
  expect(ask.mock.calls[0][0]).toBe('https://vault.example/prefix/capabilities');
});
it('requires the original resource on reconnect and explicit acknowledgement of every affected endpoint', async () => {
  const { client, manager, add } = setup();
  const a = await add('a');
  const b = await add('b');
  const choices = await manager.prepare('instagram', '', a).connect(fresh());
  await expect(choices.save('b', fresh())).rejects.toThrow(/different account/);
  expect(client.attach).toHaveBeenCalledTimes(2);
  await expect(manager.revoke(a, [a.id], fresh())).rejects.toThrow(/changed/);
  expect(client.revoke).not.toHaveBeenCalled();
  client.revoke.mockRejectedValueOnce(new InstagramError('manual-revocation'));
  await expect(manager.revoke(a, [a.id, b.id], fresh())).rejects.toThrow(/Meta Business/);
  expect(listEndpoints().map((r) => r.status)).toEqual(['connected', 'connected']);
  await manager.revoke(a, [a.id, b.id], fresh());
  expect(listEndpoints().map((r) => r.status)).toEqual(['reconnect', 'reconnect']);
});
it('hides and locks private records on sign-out, and restores them for the verified owner', async () => {
  const { manager, add, client } = setup();
  const row = await add('a');
  await manager.signOut!('instagram', fresh());
  expect(await manager.list()).toEqual([]);
  await expect(manager.remove(row, fresh())).rejects.toThrow(/owns this connection/);
  expect(client.detach).not.toHaveBeenCalled();
  await manager.signIn!('instagram', fresh());
  expect(await manager.list()).toEqual([row]);
});
it('retains the last verified identity and check time if a service is offline', async () => {
  const { manager, add, client } = setup();
  const row = await add('a');
  client.check.mockRejectedValueOnce(new InstagramError('unavailable'));
  await expect(manager.check(row, fresh())).rejects.toThrow(/unavailable/);
  expect(await manager.list()).toEqual([{ ...row, status: 'unavailable' }]);
  client.check.mockRejectedValueOnce(new InstagramError('access'));
  await expect(manager.check(row, fresh())).rejects.toThrow(/changed/);
  expect(listEndpoints()[0]).toMatchObject({
    status: 'reconnect',
    permissions: [],
    lastCheckedAt: row.lastCheckedAt,
  });
});
it('keeps an interrupted attach retryable without creating a connected endpoint', async () => {
  const { client, close, manager, select } = setupWithBroker();
  try {
    const attach = client.attach;
    jest.spyOn(client, 'attach').mockImplementationOnce(async (...args) => {
      await attach(...args);
      throw new InstagramError('unavailable'); // The broker committed but the phone lost the reply.
    });
    await expect(select('7001')).rejects.toThrow(/unavailable/);
    expect(listEndpoints()).toEqual([]);
    expect(listPendingDetaches()).toHaveLength(1);
    const saved = await select('7001');
    expect(listPendingDetaches()).toEqual([]);
    await expect(manager.check(saved, fresh())).resolves.toBeUndefined();
  } finally {
    close();
  }
});

it('re-adds an endpoint removed offline on the first selection after reconnecting', async () => {
  const { client, close, manager, select } = setupWithBroker();
  try {
    const original = await select('7001');
    jest.spyOn(client, 'detach').mockRejectedValueOnce(new InstagramError('unavailable'));
    await manager.remove(original, fresh());
    expect(listPendingDetaches()).toMatchObject([{ kind: 'detach', resourceId: '7001' }]);
    const saved = await select('7001');
    expect(listPendingDetaches()).toEqual([]);
    await expect(manager.check(saved, fresh())).resolves.toBeUndefined();
  } finally {
    close();
  }
});

it('reconciles an attachment journalled by an older app before retrying the selection', async () => {
  const { client, add } = setup();
  // Earlier app versions stored 'attach' when the broker did not track binding creators.
  expoDb.runSync(
    `INSERT INTO pending_endpoint_detaches
       (id,kind,provider_id,service_url,authority,owner_id,resource_id,remote_grant_id)
     VALUES ('original-operation','attach','instagram','',?,'owner','a','grant')`,
    client.baseUrl,
  );
  await add('a');
  expect(client.detach).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'original-operation', kind: 'attach', resourceId: 'a' }),
    expect.anything(),
  );
  expect(listPendingDetaches()).toEqual([]);
});

it('repairs a restored endpoint with a missing broker attachment while preserving the shared account', async () => {
  const { client, close, manager, select } = setupWithBroker();
  try {
    const a = await select('7001');
    const b = await select('7002');
    await manager.rename(a, 'Studio', fresh());
    await manager.setEnabled(a, false, fresh());
    // An older local snapshot still has A after the broker detached A. B keeps their grant alive.
    const grant = getEndpointGrant(a.grantId!)!;
    await client.detach(
      { ...grant, resourceId: '7001', kind: 'detach', id: 'prior-removal' },
      fresh(),
    );
    await expect(manager.check(a, fresh())).rejects.toThrow(/Reconnect/);
    const repaired = await select('7001', a);
    expect(repaired).toMatchObject({
      id: a.id,
      grantId: b.grantId,
      nickname: 'Studio',
      enabled: false,
      status: 'connected',
    });
    await expect(manager.check(repaired, fresh())).resolves.toBeUndefined();
    await expect(manager.check(b, fresh())).resolves.toBeUndefined();

    // Cancel another reconnect after its idempotent attach has already reached the broker.
    const cancel = new AbortController();
    const attach = client.attach;
    jest.spyOn(client, 'attach').mockImplementationOnce(async (...args) => {
      const result = await attach(...args);
      cancel.abort();
      return result;
    });
    await expect(select('7001', repaired, cancel.signal)).rejects.toThrow(/cancelled/);
    expect(listPendingDetaches()).toMatchObject([{ kind: 'select', resourceId: '7001' }]);
    await manager.list(); // queues recovery before the next serialized write
    await select('7002', b);
    expect(listPendingDetaches()).toEqual([]);
    await expect(manager.check(repaired, fresh())).resolves.toBeUndefined();
    await expect(manager.check(b, fresh())).resolves.toBeUndefined();
  } finally {
    close();
  }
});

it('lets the owner of the device forget an unavailable provider without exposing stored identities', async () => {
  const { add } = setup();
  const original = await add('a');
  const manager = createEndpointManager([]);
  const [redacted] = await manager.list();
  expect(redacted).toMatchObject({
    id: original.id,
    localOnly: true,
    resourceId: null,
    nickname: null,
    authority: null,
  });
  expect(JSON.stringify(redacted)).not.toContain('Team');
  await manager.remove(redacted, fresh());
  expect(await manager.list()).toEqual([]);
});
it('keeps a connection when removal is cancelled before the owner check completes', async () => {
  const { add, manager } = setup();
  const original = await add('a');
  const cancel = new AbortController();
  const removing = manager.remove(original, cancel.signal);
  cancel.abort();
  await expect(removing).rejects.toThrow(/cancelled/);
  expect(await manager.list()).toEqual([original]);
});
