import { parseAllowedUrl } from './allowed-url';
import {
  acceptsSingleFileMp4,
  CAPABILITIES_REJECTION_MESSAGE,
  checkCapabilities,
  type Capabilities,
} from './capabilities';
import { EXPIRY_BUFFER_MS, isTokenExpired } from './capability-token';
import { clientHeaders } from './client-identity';
import { publishFetch } from './publish-chunk';
import { readRetryAfterMs } from './tus-client';
import type { Destination } from './types';
import type { VideoReplyTarget } from './video-replies';
import { artifactUrl, isReplyTime, playbackCredentials } from './view-link';

export const PUBLIC_VAULT_SERVER = 'https://pulse.os.mieweb.org/pulsevault';
export const PUBLIC_PULSE_MAX_BYTES = 10 * 1024 * 1024;
export const PUBLIC_VAULT_ALLOWANCE =
  'People sharing this IP address can start 2 Pulses in any 24 hours. Each Pulse can be up to 10 MiB, including related files.';

const RESERVATION_TIMEOUT_MS = 8000;
const ARTIFACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USABLE_TOKEN = /^[\x21-\x7e]+$/;
const REPLY_UNAVAILABLE =
  'Can’t post to this video. Reopen the original link or publish separately.';
const PAIRING_REQUIRED = 'Open an upload link from this Vault to pair with it, then try again.';

export class PublishReservationError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'PublishReservationError';
  }
}

export function publishServerBase(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value) || /[?#]/.test(value)) {
    return null;
  }
  const url = parseAllowedUrl(value);
  if (!url || url.username || url.password) return null;
  return url.href.replace(/\/$/, '');
}

function reservationFailure(response: Response): PublishReservationError {
  const status = response.status;
  if (status === 401 || status === 403)
    return new PublishReservationError(PAIRING_REQUIRED, status);
  if (status === 429) {
    const delay = readRetryAfterMs(response.headers.get('Retry-After'));
    const retry =
      delay === undefined
        ? 'Try again later'
        : `Try again after ${new Date(Date.now() + delay).toLocaleString()}`;
    return new PublishReservationError(
      `This Vault has limited new reservations. ${retry} or choose another Vault.`,
      status,
      delay,
    );
  }
  if (status === 413)
    return new PublishReservationError(
      'This Pulse exceeds the Vault’s size limit. Shorten it or choose another Vault.',
      status,
    );
  if (status === 426)
    return new PublishReservationError(CAPABILITIES_REJECTION_MESSAGE['version-too-old'], status);
  return new PublishReservationError(
    'This Vault could not reserve an upload. Retry or choose another Vault.',
    status,
  );
}

export type PublishServer = { server: string; capabilities: Capabilities; singleFileMp4: boolean };

/** Discover on the selected server before preparing potentially large files for it. */
export async function inspectPublishServer(
  server: string,
  signal?: AbortSignal,
): Promise<PublishServer> {
  const base = publishServerBase(server);
  if (!base) throw new PublishReservationError('Choose a valid Vault address and try again.');
  const discovery = await checkCapabilities(base, signal, publishFetch);
  if (!discovery.ok)
    throw new PublishReservationError(CAPABILITIES_REJECTION_MESSAGE[discovery.reason]);
  return {
    server: base,
    capabilities: discovery.capabilities,
    singleFileMp4: acceptsSingleFileMp4(discovery),
  };
}

/** An anonymous publish additionally requires a reservation and a read-only view link. */
export async function discoverPublishServer(
  server: string,
  signal?: AbortSignal,
): Promise<PublishServer> {
  const checked = await inspectPublishServer(server, signal);
  if (!checked.capabilities.anonymousReservations)
    throw new PublishReservationError(PAIRING_REQUIRED);
  if (!checked.capabilities.viewLinks) {
    throw new PublishReservationError(
      'This Vault cannot create a playback link. Choose another Vault.',
    );
  }
  return checked;
}

/** One HTTP reservation for a new artifact. A caller that prepared files with discovery can reuse it. */
export async function requestPublishReservation(
  selected: string | PublishServer,
  signal?: AbortSignal,
  reply?: VideoReplyTarget,
): Promise<Destination> {
  const { server: base, capabilities } =
    typeof selected === 'string' ? await discoverPublishServer(selected, signal) : selected;
  // A parent view token is valid only on its own public host. Never downgrade a reply
  // to a standalone reservation if discovery changed while the sheet was open.
  if (
    reply &&
    (base !== PUBLIC_VAULT_SERVER ||
      capabilities.videoReplies !== true ||
      !playbackCredentials('id=' + reply.artifactId + '&token=' + reply.token) ||
      !isReplyTime(reply.atMs))
  ) {
    throw new PublishReservationError(REPLY_UNAVAILABLE);
  }
  const timeout = AbortSignal.timeout(RESERVATION_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const url = reply ? artifactUrl(base, reply.artifactId) + '/replies' : base + '/reservations';
  const headers = clientHeaders();
  if (reply) {
    headers.Authorization = 'Bearer ' + reply.token;
    headers['Content-Type'] = 'application/json';
  }
  try {
    const response = await publishFetch(url, {
      method: 'POST',
      headers,
      body: reply ? JSON.stringify({ atMs: reply.atMs }) : undefined,
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      signal: requestSignal,
    });
    if (response.redirected || (response.url && response.url !== url)) {
      throw new PublishReservationError(
        'This Vault redirected the reservation. Check its address or choose another Vault.',
      );
    }
    if (reply && [401, 403, 404, 410].includes(response.status))
      throw new PublishReservationError(REPLY_UNAVAILABLE, response.status);
    if (response.status !== 201) throw reservationFailure(response);

    const body = await response.json();
    // The optional same-device pairing link also contains the token. Ignore it entirely:
    // use the verified server and the structured fields directly, never a link from the reply.
    if (
      publishServerBase(body?.server) !== base ||
      typeof body?.artifactId !== 'string' ||
      !ARTIFACT_ID.test(body.artifactId) ||
      typeof body.token !== 'string' ||
      !USABLE_TOKEN.test(body.token) ||
      (reply
        ? body.replyTo?.artifactId !== reply.artifactId ||
          body.replyTo?.atMs !== reply.atMs ||
          body.artifactId.toLowerCase() === reply.artifactId.toLowerCase() ||
          body.token === reply.token
        : base === PUBLIC_VAULT_SERVER && body.replyTo != null) ||
      !Number.isSafeInteger(body.expiresAt) ||
      body.expiresAt * 1000 <= Date.now() + EXPIRY_BUFFER_MS ||
      isTokenExpired(body.token, Date.now())
    ) {
      throw new PublishReservationError(
        'This Vault returned an invalid upload reservation. Retry or choose another Vault.',
      );
    }
    return { server: base, artifactId: body.artifactId, token: body.token, ref: null };
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    if (error instanceof PublishReservationError) throw error;
    // Native errors and malformed JSON can include response text, including credentials.
    throw new PublishReservationError(
      'Could not read the reservation from this Vault. Check the connection and retry.',
    );
  }
}
