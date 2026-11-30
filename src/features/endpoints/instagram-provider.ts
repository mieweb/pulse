import type { EndpointConnection } from '@/core/types/endpoint';
import { EndpointManagerError } from './manager-contract';
import { AccessCheckError, ensureActive, type EndpointProvider } from './provider';
import { InstagramError, type InstagramClient, type InstagramConnection } from './social/instagram';

async function withInstagram<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof InstagramError)) throw error;
    if (error.kind === 'unavailable') throw new AccessCheckError(error.message, 'unavailable');
    if (['access', 'no-accounts', 'session'].includes(error.kind))
      throw new AccessCheckError(error.message, 'reconnect');
    throw new EndpointManagerError(error.message);
  }
}

export function instagramProvider(client: InstagramClient | null): EndpointProvider {
  const option = {
    id: 'instagram',
    name: 'Instagram',
    description: 'Connect an Instagram professional account.',
    canRevoke: !!client,
    managesSession: !!client,
    revokeLabel: 'Verify access ended',
    revokeDescription:
      'Remove Pulse in Meta Business Settings → Integrations → Connected apps. This may affect other accounts and devices in your business. Pulse can check whether its saved access still works.',
  };
  if (!client)
    return {
      option: { ...option, unavailableReason: 'Instagram sign-in is unavailable in this build.' },
    };

  const authority = client.baseUrl;
  function connection(
    result: InstagramConnection,
    resourceId: string,
  ): EndpointConnection & { remoteGrantId: string } {
    const asset = result.resources.find((item) => item.id === resourceId);
    if (!asset) throw new EndpointManagerError('Choose one of the accounts shared with Pulse.');
    return {
      providerId: option.id,
      serviceUrl: '',
      authority,
      ownerId: result.ownerId,
      resourceId,
      displayName: asset.displayName,
      status: 'connected',
      permissions: result.permissions,
      lastCheckedAt: Date.now(),
      remoteGrantId: result.grantId,
    };
  }
  return {
    option,
    authority: client.baseUrl,
    currentOwner: client.owner,
    signIn: (signal) => withInstagram(() => client.signIn(signal)),
    signOut: (signal) => withInstagram(() => client.signOut(signal)),
    prepare(_input, previous) {
      if (previous && previous.authority !== client.baseUrl)
        throw new EndpointManagerError('Open a build configured for the original sign-in service.');
      return {
        title: 'Connect to Instagram?',
        message:
          'Sign in through ' +
          client.baseUrl +
          ' and choose a professional account shared by your business. Meta’s login configuration requests basic account and messaging access. Pulse uses the account identity here.',
        async connect(signal) {
          const grant = await withInstagram(() => client.connect(signal, previous?.ownerId));
          ensureActive(signal);
          return {
            resources: grant.resources.map(({ id, displayName }) => ({
              id,
              label: displayName,
              detail: 'Instagram account ' + id,
            })),
            stillOwned: async () => (await client.owner()) === grant.ownerId,
            attachment(id) {
              if (previous && (grant.ownerId !== previous.ownerId || previous.resourceId !== id))
                throw new EndpointManagerError(
                  'To use a different account, choose Add endpoint. Your existing connection is still saved.',
                );
              return connection(grant, id);
            },
            async select(id, saveSignal, attachId) {
              ensureActive(saveSignal);
              const verified = await withInstagram(() =>
                attachId
                  ? client.attach(grant.ownerId, grant.grantId, id, saveSignal, attachId)
                  : client.check(grant.ownerId, grant.grantId, id, saveSignal),
              );
              return connection(verified, id);
            },
          };
        },
      };
    },
    async check(record, grant, signal) {
      if (!grant || grant.authority !== client.baseUrl)
        throw new AccessCheckError('Reconnect to verify this account.', 'reconnect');
      return connection(
        await withInstagram(() =>
          client.check(grant.ownerId, grant.remoteGrantId, record.resourceId, signal),
        ),
        record.resourceId,
      );
    },
    detach: (pending, signal) =>
      withInstagram(() =>
        client.detach(
          pending.ownerId,
          pending.remoteGrantId,
          pending.resourceId,
          signal,
          pending.id,
        ),
      ),
    revoke: (grant, signal) =>
      withInstagram(() => client.revoke(grant.ownerId, grant.remoteGrantId, signal)),
  };
}
