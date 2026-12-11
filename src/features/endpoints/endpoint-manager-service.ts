import type { EndpointRecord, PendingDetach } from '@/core/types/endpoint';
import * as db from '@/db/endpoints';
import { cleanDisplayText } from '@/utils/display-text';
import { instagramProvider } from './instagram-provider';
import {
  EndpointManagerError,
  type EndpointManagerService,
  type ManagedEndpoint,
} from './manager-contract';
import { AccessCheckError, ensureActive, type EndpointProvider } from './provider';
import { pulseVaultProvider } from './pulsevault';
import { instagramClient } from './social/instagram-runtime';
import { localYouTubeBindings, youtubeClient } from './social/youtube-runtime';
import { youtubeProvider } from './youtube-provider';

function changed(): never {
  throw new EndpointManagerError('This endpoint changed. Open it again and retry.');
}

export function createEndpointManager(
  providers: readonly EndpointProvider[],
): EndpointManagerService {
  const registry = new Map(providers.map((provider) => [provider.option.id, provider]));
  // Remote attach/detach and revocation are ordered with local changes to the same grant.
  let writes: Promise<unknown> = Promise.resolve();
  function inOrder<T>(action: () => Promise<T>): Promise<T> {
    const next = writes.then(action, action);
    writes = next.catch(() => {});
    return next;
  }
  const snapshot = (endpoint: ManagedEndpoint) => {
    const row = db.getEndpoint(endpoint.id);
    if (!row || row.providerId !== endpoint.providerId || row.grantId !== endpoint.grantId)
      return changed();
    return row;
  };
  function orphaned(row: EndpointRecord) {
    const provider = registry.get(row.providerId);
    return (
      !provider ||
      (!!row.ownerId && (!provider.currentOwner || row.authority !== provider.authority))
    );
  }
  async function visible(row: EndpointRecord) {
    if (!row.ownerId) return true;
    const provider = registry.get(row.providerId);
    return (
      provider?.authority === row.authority && (await provider.currentOwner?.()) === row.ownerId
    );
  }
  async function owned(endpoint: ManagedEndpoint) {
    const row = snapshot(endpoint);
    if (!(await visible(row)))
      throw new EndpointManagerError('Sign in with the account that owns this connection.');
    return snapshot(endpoint);
  }
  async function finishDetach(pending: PendingDetach) {
    // The local commit can consume an attach marker while this cleanup waits for the mutex.
    if (!db.listPendingDetaches().some((item) => item.id === pending.id)) return true;
    const provider = registry.get(pending.providerId);
    const signal = AbortSignal.timeout(10000);
    if (
      provider?.detach &&
      provider.authority === pending.authority &&
      (await provider.currentOwner?.()) === pending.ownerId
    ) {
      await provider.detach(pending, signal);
    } else if (!(await provider?.recoverLocalDetach?.(pending, signal))) {
      return false;
    }
    db.completeDetach(pending.id);
    return true;
  }
  let reconciling = false;
  function reconcile() {
    if (reconciling) return;
    reconciling = true;
    void (async () => {
      for (const pending of db.listPendingDetaches()) {
        // Keep local edits/other owners responsive when a service is offline.
        await inOrder(() => finishDetach(pending)).catch(() => {});
      }
    })()
      .catch(() => {})
      .finally(() => {
        reconciling = false;
      });
  }
  return {
    providers: providers.map((provider) => provider.option),
    async sessionOwner(id) {
      return !!(await registry.get(id)?.currentOwner?.());
    },
    async signIn(id, signal) {
      const provider = registry.get(id);
      if (!provider?.signIn) throw new EndpointManagerError('Sign-in is unavailable.');
      await provider.signIn(signal);
    },
    async signOut(id, signal) {
      ensureActive(signal);
      const provider = registry.get(id);
      if (!provider?.signOut) throw new EndpointManagerError('Sign-out is unavailable.');
      await provider.signOut(signal);
    },
    async list() {
      reconcile();
      const rows = db.listEndpoints();
      const visibleRows = await Promise.all(
        rows.map(async (row): Promise<ManagedEndpoint | null> => {
          if (orphaned(row)) {
            // A changed build can forget its local copy without exposing another owner's identity.
            return {
              id: row.id,
              providerId: row.providerId,
              displayName: 'Unavailable connection',
              localOnly: true,
              nickname: null,
              serviceUrl: null,
              authority: null,
              resourceId: null,
              enabled: row.enabled,
              status: 'authorization-needed',
              permissions: [],
              lastCheckedAt: null,
              grantId: null,
            };
          }
          return (await visible(row)) ? row : null;
        }),
      );
      return visibleRows.filter((row): row is ManagedEndpoint => row !== null);
    },
    prepare(providerId, input, replacing) {
      const provider = registry.get(providerId);
      if (!provider?.prepare)
        throw new EndpointManagerError(
          provider?.option.unavailableReason || 'This provider is unavailable.',
        );
      const previous = replacing ? snapshot(replacing) : undefined;
      if (previous && previous.providerId !== providerId) return changed();
      const review = provider.prepare(
        input,
        previous,
        previous?.grantId ? db.getEndpointGrant(previous.grantId) : null,
      );
      return {
        ...review,
        async connect(signal) {
          const choices = await review.connect(signal);
          if (signal.aborted) {
            choices.cancel?.();
            ensureActive(signal);
          }
          return {
            resources: choices.resources,
            stillOwned: choices.stillOwned,
            cancel: choices.cancel,
            save(id, saveSignal) {
              return inOrder(async () => {
                ensureActive(saveSignal);
                if (replacing) await owned(replacing);
                if (!choices.resources.some((r) => r.id === id))
                  throw new EndpointManagerError('Choose one of the verified destinations.');
                // Finish pending removals before a new attach can reuse the remote binding.
                if (provider.detach) {
                  for (const item of db.listPendingDetaches()) {
                    if (
                      item.authority === provider.authority &&
                      item.providerId === providerId &&
                      item.resourceId === id &&
                      item.ownerId === (await provider.currentOwner?.())
                    ) {
                      await finishDetach(item);
                    }
                  }
                }
                ensureActive(saveSignal);
                const binding = choices.attachment?.(id);
                const marker = binding
                  ? db.beginEndpointAttachment(binding, binding.remoteGrantId)
                  : undefined;
                const verified = await choices.select(id, saveSignal, marker);
                ensureActive(saveSignal);
                return db.saveEndpoint(verified, previous?.id, previous?.grantId, marker);
              });
            },
          };
        },
      };
    },
    async check(endpoint, signal) {
      const row = await owned(endpoint);
      const provider = registry.get(row.providerId);
      if (!provider?.check)
        throw new EndpointManagerError('Connection checking is unavailable for this provider.');
      const grant = row.grantId ? db.getEndpointGrant(row.grantId) : null;
      try {
        const result = await provider.check(row, grant, signal);
        ensureActive(signal);
        db.saveEndpoint(result, row.id, row.grantId);
      } catch (error) {
        if (!signal.aborted && error instanceof AccessCheckError)
          db.setEndpointStatus(row.id, error.status, row.grantId);
        throw error;
      }
    },
    async rename(endpoint, nickname, signal) {
      const row = await owned(endpoint);
      ensureActive(signal);
      db.renameEndpoint(row.id, cleanDisplayText(nickname, 100));
    },
    async setEnabled(endpoint, enabled, signal) {
      const row = await owned(endpoint);
      ensureActive(signal);
      db.setEndpointEnabled(row.id, enabled);
    },
    async remove(endpoint, signal) {
      await inOrder(async () => {
        const row = endpoint.localOnly ? db.getEndpoint(endpoint.id) : await owned(endpoint);
        if (!row || (endpoint.localOnly && !orphaned(row))) return changed();
        ensureActive(signal);
        db.removeEndpoint(row.id);
      });
      reconcile();
    },
    revoke(endpoint, acknowledgedIds, signal) {
      return inOrder(async () => {
        const row = await owned(endpoint);
        const provider = registry.get(row.providerId);
        const grant = row.grantId ? db.getEndpointGrant(row.grantId) : null;
        if (!grant || !provider?.revoke)
          throw new EndpointManagerError('There is no grant to revoke here.');
        const affected = db.listEndpoints().filter((other) => other.grantId === grant.id);
        if (
          affected.length !== acknowledgedIds.length ||
          !affected.every((other) => acknowledgedIds.includes(other.id))
        )
          return changed();
        ensureActive(signal);
        await provider.revoke(grant, signal);
        db.revokeEndpointGrant(grant.id);
      });
    },
  };
}

export const endpointManager = createEndpointManager([
  pulseVaultProvider,
  instagramProvider(instagramClient),
  youtubeProvider(youtubeClient, localYouTubeBindings),
]);
