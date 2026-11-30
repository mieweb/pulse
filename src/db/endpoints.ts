import { and, asc, eq } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import type {
  EndpointConnection,
  EndpointGrant,
  EndpointIdentity,
  EndpointRecord,
  EndpointStatus,
  PendingDetach,
} from '@/core/types/endpoint';
import { db } from './client';
import {
  endpointGrants,
  endpoints,
  localSettings,
  pendingEndpointDetaches,
  uploadDestinations,
} from './schema';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function identityOf(endpoint: EndpointIdentity): EndpointIdentity {
  const { providerId, serviceUrl, authority, ownerId, resourceId } = endpoint;
  return { providerId, serviceUrl, authority, ownerId, resourceId };
}

function sameResource(
  table: typeof endpoints | typeof pendingEndpointDetaches,
  key: EndpointIdentity,
) {
  return and(
    eq(table.providerId, key.providerId),
    eq(table.serviceUrl, key.serviceUrl),
    eq(table.authority, key.authority),
    eq(table.ownerId, key.ownerId),
    eq(table.resourceId, key.resourceId),
  );
}

export function listEndpoints(): EndpointRecord[] {
  return db.select().from(endpoints).orderBy(asc(endpoints.displayName), asc(endpoints.id)).all();
}

/** Register previously paired servers as link-only once. The reservation and its credential
 * are never consumed or copied, and removing the connection later is permanent. */
export function importPairedServers(
  toConnection: (server: string) => EndpointConnection | null,
): void {
  const marker = 'endpoints.paired-servers-imported';
  db.transaction((tx) => {
    if (
      tx
        .select({ key: localSettings.key })
        .from(localSettings)
        .where(eq(localSettings.key, marker))
        .get()
    )
      return;
    for (const { server } of tx
      .selectDistinct({ server: uploadDestinations.server })
      .from(uploadDestinations)
      .all()) {
      const registration = toConnection(server);
      if (!registration) continue;
      tx.insert(endpoints)
        .values({
          ...identityOf(registration),
          id: Crypto.randomUUID(),
          displayName: registration.displayName,
          status: 'link-only',
          permissions: [],
          lastCheckedAt: null,
        })
        .onConflictDoNothing()
        .run();
    }
    tx.insert(localSettings).values({ key: marker, value: '1' }).run();
  });
}

export function getEndpoint(id: string): EndpointRecord | null {
  return db.select().from(endpoints).where(eq(endpoints.id, id)).get() ?? null;
}

export function getEndpointGrant(id: string): EndpointGrant | null {
  return db.select().from(endpointGrants).where(eq(endpointGrants.id, id)).get() ?? null;
}

function grantFor(tx: Transaction, connection: EndpointConnection): string | null {
  const { providerId, authority, ownerId, remoteGrantId } = connection;
  if (!remoteGrantId) return null;
  if (!providerId || !authority || !ownerId || !connection.resourceId) {
    throw new Error('This authorization is missing its owner or account identity.');
  }
  const grant = tx
    .select()
    .from(endpointGrants)
    .where(
      and(
        eq(endpointGrants.providerId, providerId),
        eq(endpointGrants.authority, authority),
        eq(endpointGrants.ownerId, ownerId),
        eq(endpointGrants.remoteGrantId, remoteGrantId),
      ),
    )
    .get();
  if (grant) return grant.id;
  const id = Crypto.randomUUID();
  tx.insert(endpointGrants).values({ id, providerId, authority, ownerId, remoteGrantId }).run();
  return id;
}

function pruneGrant(tx: Transaction, grantId: string | null) {
  if (
    grantId &&
    !tx.select({ id: endpoints.id }).from(endpoints).where(eq(endpoints.grantId, grantId)).get()
  ) {
    tx.delete(endpointGrants).where(eq(endpointGrants.id, grantId)).run();
  }
}

/** Save a verified result, keeping display preferences on duplicate registration. A reconnect
 * is conditional on the original row still existing for that provider, authority, owner and
 * resource. A late browser return cannot recreate a removed row or switch accounts. */
export function saveEndpoint(
  connection: EndpointConnection,
  reconnectId?: string,
  expectedGrantId?: string | null,
  pendingAttachmentId?: string | null,
): EndpointRecord {
  return db.transaction((tx) => {
    const key = identityOf(connection);
    const match = tx.select().from(endpoints).where(sameResource(endpoints, key)).get();
    if (
      reconnectId !== undefined &&
      (match?.id !== reconnectId ||
        (expectedGrantId !== undefined && match.grantId !== expectedGrantId))
    ) {
      throw new Error('The endpoint changed. Add a different account as a new endpoint.');
    }
    if (pendingAttachmentId && !connection.remoteGrantId)
      throw new Error('Missing authorization for this account.');
    if (connection.remoteGrantId) {
      const pending = pendingBinding(tx, key, connection.remoteGrantId);
      if (pendingAttachmentId) {
        if (pending?.id !== pendingAttachmentId || pending.kind !== 'attach') {
          throw new Error('The connection attempt expired. Connect the account again.');
        }
        tx.delete(pendingEndpointDetaches)
          .where(eq(pendingEndpointDetaches.id, pendingAttachmentId))
          .run();
      } else if (pending) {
        throw new Error('Finish removing this account before reconnecting it.');
      }
    }
    const grantId = grantFor(tx, connection);
    const access = {
      grantId,
      displayName: connection.displayName,
      status: connection.status,
      permissions: [...new Set(connection.permissions)],
      lastCheckedAt: connection.lastCheckedAt,
    };
    if (match) {
      const saved = tx
        .update(endpoints)
        .set(access)
        .where(eq(endpoints.id, match.id))
        .returning()
        .get();
      if (match.grantId !== grantId) {
        queueDetach(tx, match);
        pruneGrant(tx, match.grantId);
      }
      return saved;
    }
    return tx
      .insert(endpoints)
      .values({ id: Crypto.randomUUID(), ...key, ...access })
      .returning()
      .get();
  });
}

export function renameEndpoint(id: string, nickname: string | null): void {
  db.update(endpoints)
    .set({ nickname: nickname?.trim() || null })
    .where(eq(endpoints.id, id))
    .run();
}

export function setEndpointEnabled(id: string, enabled: boolean): void {
  db.update(endpoints).set({ enabled }).where(eq(endpoints.id, id)).run();
}

export function setEndpointStatus(
  id: string,
  status: EndpointStatus,
  expectedGrantId?: string | null,
): void {
  db.transaction((tx) => {
    const row = tx.select().from(endpoints).where(eq(endpoints.id, id)).get();
    if (!row || (expectedGrantId !== undefined && row.grantId !== expectedGrantId)) {
      throw new Error('The endpoint changed. Open it again to check access.');
    }
    tx.update(endpoints)
      .set({ status, ...(status === 'reconnect' ? { permissions: [] } : {}) })
      .where(eq(endpoints.id, id))
      .run();
  });
}

function pendingBinding(tx: Transaction, key: EndpointIdentity, remoteGrantId: string) {
  return tx
    .select()
    .from(pendingEndpointDetaches)
    .where(
      and(
        sameResource(pendingEndpointDetaches, key),
        eq(pendingEndpointDetaches.remoteGrantId, remoteGrantId),
      ),
    )
    .get();
}

/** Before contacting the broker, record how to undo a possibly successful attach after a crash.
 * Re-checks of a resource already attached under this grant need no compensation. */
export function beginEndpointAttachment(
  key: EndpointIdentity,
  remoteGrantId: string,
): string | null {
  if (!key.providerId || !key.ownerId || !key.resourceId || !key.authority || !remoteGrantId) {
    throw new Error('Missing account or authorization identity.');
  }
  return db.transaction((tx) => {
    if (pendingBinding(tx, key, remoteGrantId))
      throw new Error('Finish removing this account before reconnecting it.');
    const current = tx
      .select({ grant: endpointGrants.remoteGrantId })
      .from(endpoints)
      .innerJoin(endpointGrants, eq(endpoints.grantId, endpointGrants.id))
      .where(sameResource(endpoints, key))
      .get();
    if (current?.grant === remoteGrantId) return null;
    const id = Crypto.randomUUID();
    tx.insert(pendingEndpointDetaches)
      .values({ ...identityOf(key), id, remoteGrantId, kind: 'attach' })
      .run();
    return id;
  });
}

function queueDetach(tx: Transaction, row: EndpointRecord): void {
  if (!row.grantId) return;
  const grant = tx.select().from(endpointGrants).where(eq(endpointGrants.id, row.grantId)).get();
  if (!grant) throw new Error('The endpoint authorization is missing.');
  tx.insert(pendingEndpointDetaches)
    .values({ id: Crypto.randomUUID(), ...identityOf(row), remoteGrantId: grant.remoteGrantId })
    .run();
}

/** Detach just this resource. Its grant can still serve other endpoints. Persist the pending
 * remote operation in the same transaction as forgetting the endpoint locally. */
export function removeEndpoint(id: string): void {
  db.transaction((tx) => {
    const row = tx.select().from(endpoints).where(eq(endpoints.id, id)).get();
    if (!row) return;
    queueDetach(tx, row);
    tx.delete(endpoints).where(eq(endpoints.id, id)).run();
    pruneGrant(tx, row.grantId);
  });
}

export function listPendingDetaches(): PendingDetach[] {
  return db.select().from(pendingEndpointDetaches).all();
}

export function completeDetach(id: string): void {
  db.delete(pendingEndpointDetaches).where(eq(pendingEndpointDetaches.id, id)).run();
}

/** Call only after the provider confirms grant-wide revocation. */
export function revokeEndpointGrant(grantId: string): void {
  db.transaction((tx) => {
    tx.update(endpoints)
      .set({ status: 'reconnect', permissions: [], grantId: null })
      .where(eq(endpoints.grantId, grantId))
      .run();
    tx.delete(endpointGrants).where(eq(endpointGrants.id, grantId)).run();
  });
}
