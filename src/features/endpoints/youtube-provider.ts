import type { EndpointConnection, PendingDetach } from '@/core/types/endpoint';
import { EndpointManagerError } from './manager-contract';
import { AccessCheckError, ensureActive, type EndpointProvider } from './provider';
import {
  YOUTUBE_READONLY,
  YouTubeError,
  type YouTubeConnection,
  type createYouTubeClient,
} from './social/youtube-google';
import { googleIOSConfig } from './social/youtube-ios-config';

type Client = ReturnType<typeof createYouTubeClient>;
type LocalBindings = Pick<Client, 'authority' | 'owner' | 'detach'>;

async function withYouTube<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof YouTubeError)) throw error;
    if (error.kind === 'unavailable') throw new AccessCheckError(error.message, 'unavailable');
    if (['session', 'access', 'no-accounts'].includes(error.kind))
      throw new AccessCheckError(error.message, 'reconnect');
    throw new EndpointManagerError(error.message);
  }
}

export function youtubeProvider(
  client: Client | null,
  localBindings?: (clientId: string) => LocalBindings | null,
): EndpointProvider {
  async function recoverLocalDetach(pending: PendingDetach, signal: AbortSignal) {
    const prior = googleIOSConfig(pending.authority.split('/').at(-1));
    const bindings = prior && localBindings?.(prior.clientId);
    if (
      !bindings ||
      bindings.authority !== pending.authority ||
      pending.ownerId !== (await bindings.owner())
    )
      return false;
    await withYouTube(() => bindings.detach(pending, signal));
    return true;
  }
  const option = {
    id: 'youtube',
    name: 'YouTube',
    description: 'Connect a YouTube channel.',
    canRevoke: !!client,
    resourceLabel: 'Channel ID',
    authorityDisplay: 'https://accounts.google.com',
    permissionLabels: {
      openid: 'Verify your Google identity',
      [YOUTUBE_READONLY]: 'View your YouTube account (read-only)',
    },
    removeDescription:
      'Pulse deletes the saved Google credentials when you remove the last channel using them. You can revoke access separately in your Google Account.',
    revokeLabel: 'Revoke Google access',
    revokeDescription:
      'Google will revoke Pulse’s access for this Google account across devices. This can disconnect other YouTube channels and Google services you authorized for Pulse. Each channel listed below will need to reconnect.',
  };
  if (!client)
    return {
      recoverLocalDetach,
      option: { ...option, unavailableReason: 'YouTube sign-in is unavailable in this build.' },
    };

  const authority = client.authority;
  function connection(
    access: YouTubeConnection,
    id: string,
  ): EndpointConnection & { remoteGrantId: string } {
    const channel = access.resources.find((resource) => resource.id === id);
    if (!channel) throw new EndpointManagerError('Choose a YouTube channel verified by Google.');
    return {
      providerId: option.id,
      serviceUrl: '',
      authority,
      ownerId: access.ownerId,
      resourceId: id,
      displayName: channel.displayName,
      status: 'connected',
      permissions: access.permissions,
      lastCheckedAt: Date.now(),
      remoteGrantId: access.grantId,
    };
  }

  return {
    option,
    recoverLocalDetach,
    authority,
    currentOwner: client.owner,
    prepare(_input, previous, previousGrant) {
      if (previous && previous.authority !== authority)
        throw new EndpointManagerError(
          'Open the build that originally connected this YouTube channel.',
        );
      return {
        title: 'Connect to YouTube?',
        message:
          'Google handles sign-in. Pulse verifies your Google identity and requests read-only YouTube access to find your channel ID and title. Pulse keeps its access tokens in this iPhone’s Keychain.',
        async connect(signal) {
          const offer = await withYouTube(() => client.connect(signal, previous?.ownerId));
          if (previousGrant && offer.grantId !== previousGrant.remoteGrantId) {
            offer.cancel();
            throw new EndpointManagerError(
              'Reconnect with the original Google account, or choose Add endpoint to use another account.',
            );
          }
          return {
            resources: offer.resources.map(({ id, displayName }) => ({
              id,
              label: displayName,
              detail: 'YouTube channel ' + id,
            })),
            stillOwned: async () => (await client.owner()) === offer.ownerId,
            cancel: offer.cancel,
            attachment(id) {
              if (previous && (previous.ownerId !== offer.ownerId || previous.resourceId !== id))
                throw new EndpointManagerError(
                  'Reconnect the original YouTube channel. To save a different channel, choose Add endpoint.',
                );
              return connection(offer, id);
            },
            async select(id, saveSignal, operationId) {
              ensureActive(saveSignal);
              if (!operationId)
                throw new EndpointManagerError(
                  'The connection attempt expired. Connect the channel again.',
                );
              const checked = await withYouTube(() => offer.attach(id, saveSignal, operationId));
              return connection(checked, id);
            },
          };
        },
      };
    },
    async check(row, grant, signal) {
      if (!grant || grant.authority !== authority)
        throw new AccessCheckError(
          'Reconnect this YouTube channel to check its access.',
          'reconnect',
        );
      const checked = await withYouTube(() =>
        client.check(grant.ownerId, grant.remoteGrantId, row.resourceId, signal),
      );
      return connection(checked, row.resourceId);
    },
    detach: (pending, signal) => withYouTube(() => client.detach(pending, signal)),
    revoke: (grant, signal) =>
      withYouTube(() => client.revoke(grant.ownerId, grant.remoteGrantId, signal)),
  };
}
