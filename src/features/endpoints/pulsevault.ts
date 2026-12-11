import {
  CAPABILITIES_REJECTION_MESSAGE,
  checkCapabilities,
} from '@/features/upload/core/capabilities';
import { isTokenExpired } from '@/features/upload/core/capability-token';
import {
  pairingLinkParams,
  parseUploadDeepLink,
  serverBaseUrl,
} from '@/features/upload/pairing/deep-link';
import { LINK_HOST } from '@/features/upload/pairing/link-host';
import { pairConfirmedLink } from '@/features/upload/pairing/pair-confirmed-link';
import { EndpointManagerError } from './manager-contract';
import { AccessCheckError, ensureActive, type EndpointProvider } from './provider';
import { pulseVaultRegistration } from './pulsevault-registration';

async function checkServer(server: string, signal: AbortSignal) {
  const result = await checkCapabilities(server, signal);
  ensureActive(signal);
  if (!result.ok)
    throw new AccessCheckError(CAPABILITIES_REJECTION_MESSAGE[result.reason], 'unavailable');
}

export const pulseVaultProvider: EndpointProvider = {
  option: {
    id: 'pulsevault',
    name: 'PulseVault',
    description: 'Register a server for upload links from TimeHuddle or another host.',
    inputLabel: 'Server address or Pulse upload link',
    inputPlaceholder: 'https://your-server.example/pulsevault',
  },
  prepare(input, replacing) {
    const value = input.trim() || replacing?.serviceUrl || '';
    const pairing =
      pairingLinkParams(value, LINK_HOST) !== null ? parseUploadDeepLink(value, LINK_HOST) : null;
    if (pairing && !pairing.ok)
      throw new EndpointManagerError(
        'This upload link could not be read. Ask the host for a new one.',
      );
    const link = pairing?.ok ? pairing.link : null;
    const server = serverBaseUrl(link ? link.server : value);
    if (!server)
      throw new EndpointManagerError(
        'Enter a secure server address, including its path, or paste a Pulse upload link.',
      );
    if (replacing && replacing.serviceUrl !== server)
      throw new EndpointManagerError('Add a different server as a new endpoint.');
    if (link && isTokenExpired(link.token, Date.now()))
      throw new EndpointManagerError(
        'This upload link has expired. Request a new link from its host.',
      );
    return {
      title: 'Contact this PulseVault?',
      message:
        server +
        (link
          ? '\nPulse will check this server. Saving also adds the supplied upload link to your pending links.'
          : '\nPulse will check which upload protocol this server supports. For each upload, open a link from the host.'),
      async connect(signal) {
        await checkServer(server, signal);
        return {
          resources: [{ id: server, label: server, detail: 'Upload link only' }],
          async select(id, saveSignal) {
            ensureActive(saveSignal);
            if (id !== server) throw new EndpointManagerError('Choose the verified server.');
            if (link) {
              if (isTokenExpired(link.token, Date.now()))
                throw new EndpointManagerError(
                  'This link expired. Request a new one from the host.',
                );
              const result = await pairConfirmedLink(link, { signal: saveSignal });
              if (!result.ok)
                throw new EndpointManagerError(
                  result.reason === 'refused' || result.reason === 'unconfirmed'
                    ? 'The server refused this link. Ask the host for a new one.'
                    : result.reason === 'not-saved'
                      ? 'Could not save the upload link. Try again.'
                      : CAPABILITIES_REJECTION_MESSAGE[result.reason],
                );
            }
            return pulseVaultRegistration(server, Date.now())!;
          },
        };
      },
    };
  },
  async check(record, _grant, signal) {
    const registration = pulseVaultRegistration(record.serviceUrl, null);
    if (!registration)
      throw new EndpointManagerError('Register this server again using its secure address.');
    await checkServer(registration.serviceUrl, signal);
    return { ...registration, lastCheckedAt: Date.now() };
  },
};
