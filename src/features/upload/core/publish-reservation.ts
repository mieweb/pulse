import { pairedServerBase, publishServerBase } from './allowed-url';
import {
  acceptsSingleFileMp4,
  CAPABILITIES_REJECTION_MESSAGE,
  checkCapabilities,
  type Capabilities,
} from './capabilities';
import { EXPIRY_BUFFER_MS, isTokenExpired, isVaultPairingCredential } from './capability-token';
import { clientHeaders } from './client-identity';
import { publishFetch } from './publish-chunk';
import { readRetryAfterMs } from './tus-client';
import type { Destination } from './types';

export const PUBLIC_VAULT_SERVER = 'https://pulse.os.mieweb.org/pulsevault';
export const PUBLIC_PULSE_MAX_BYTES = 10 * 1024 * 1024;
export const PUBLIC_VAULT_ALLOWANCE =
  'People sharing this IP address can start 2 Pulses in any 24 hours. Each Pulse can be up to 10 MiB, including related files.';

const RESERVATION_TIMEOUT_MS = 8000;
const ARTIFACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USABLE_TOKEN = /^[\x21-\x7e]+$/;
export const RECONNECT_VAULT =
  'Open a new pairing link from this Vault to reconnect, then publish again.';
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

// Kept here for the existing Publish picker. Pairing links use the credential-specific validator.
export { publishServerBase };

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
  paired = false,
): Promise<PublishServer> {
  const base = paired ? pairedServerBase(server) : publishServerBase(server);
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

type VaultGrant = { server: string; token: string; expiresAt: number };

/** Check the selected Vault before spending an enrollment code or preparing publish files. */
export async function discoverPublishServer(
  server: string,
  signal?: AbortSignal,
  paired = false,
): Promise<PublishServer> {
  const checked = await inspectPublishServer(server, signal, paired);
  if (paired && !checked.capabilities.pairedReservations)
    throw new PublishReservationError(
      'This Vault does not support reusable pairing. Open an upload link from the Vault instead.',
    );
  if (!paired && !checked.capabilities.anonymousReservations)
    throw new PublishReservationError(PAIRING_REQUIRED);
  if (!checked.capabilities.viewLinks) {
    throw new PublishReservationError(
      'This Vault cannot create a playback link. Choose another Vault.',
    );
  }
  return checked;
}

function usableCredential(token: unknown): token is string {
  return typeof token === 'string' && USABLE_TOKEN.test(token);
}

function usableExpiry(value: unknown, bufferMs = 0): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Number.isFinite(new Date(value * 1000).getTime()) &&
    value * 1000 > Date.now() + bufferMs
  );
}

export function isPairingRefused(status?: number): boolean {
  return status === 401 || status === 403 || status === 410;
}

async function postCredential(
  server: string,
  path: '/reservations' | '/pairings/reservations' | '/pairings/redeem',
  bearer: string | undefined,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const url = server + path;
  const redeem = path === '/pairings/redeem';
  const timeout = AbortSignal.timeout(RESERVATION_TIMEOUT_MS);
  try {
    const response = await publishFetch(url, {
      method: 'POST',
      headers: { ...clientHeaders(), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (
      response.redirected ||
      (response.url && response.url !== url) ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new PublishReservationError(
        'This Vault redirected the request. Check its address or choose another Vault.',
      );
    }
    if (response.status !== (redeem ? 200 : 201)) {
      if (bearer && isPairingRefused(response.status))
        throw new PublishReservationError(RECONNECT_VAULT, response.status);
      throw reservationFailure(response);
    }
    const body: unknown = await response.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    if (error instanceof PublishReservationError) throw error;
    // Native errors and malformed JSON can contain secrets.
    throw new PublishReservationError(
      'Could not read the response from this Vault. Check the connection and retry.',
    );
  }
}

/** Exchange a one-use QR/link code for a device grant. Neither credential is part of any URL. */
export async function redeemVaultPairing(
  server: string,
  code: string,
  signal?: AbortSignal,
): Promise<VaultGrant> {
  if (!isVaultPairingCredential(code))
    throw new PublishReservationError('Open a valid pairing link from this Vault and try again.');
  const checked = await discoverPublishServer(server, signal, true);
  const body = await postCredential(checked.server, '/pairings/redeem', code, signal);
  if (
    pairedServerBase(body.server) !== checked.server ||
    !isVaultPairingCredential(body.token) ||
    body.token === code ||
    !usableExpiry(body.expiresAt)
  ) {
    throw new PublishReservationError(
      'This Vault returned an invalid pairing. Open a new pairing link and try again.',
    );
  }
  return { server: checked.server, token: body.token, expiresAt: body.expiresAt };
}

/** Obtain one fresh artifact credential for an anonymous or paired publish. */
export async function requestPublishReservation(
  selected: string | PublishServer,
  signal?: AbortSignal,
  grant?: VaultGrant,
): Promise<Destination> {
  const checked =
    typeof selected === 'string'
      ? await discoverPublishServer(selected, signal, !!grant)
      : selected;
  const { server } = checked;
  if (
    grant &&
    (pairedServerBase(server) !== server ||
      grant.server !== server ||
      !checked.capabilities.pairedReservations ||
      !isVaultPairingCredential(grant.token) ||
      !usableExpiry(grant.expiresAt))
  )
    throw new PublishReservationError(RECONNECT_VAULT);
  const body = await postCredential(
    server,
    grant ? '/pairings/reservations' : '/reservations',
    grant?.token,
    signal,
  );
  // Ignore any same-device pairing URL in the response. Only structured fields on the verified
  // server identify the transfer, and an echoed reusable grant may never become an upload token.
  if (
    (grant ? pairedServerBase(body.server) : publishServerBase(body.server)) !== server ||
    typeof body.artifactId !== 'string' ||
    !ARTIFACT_ID.test(body.artifactId) ||
    !usableCredential(body.token) ||
    body.token === grant?.token ||
    !usableExpiry(body.expiresAt, EXPIRY_BUFFER_MS) ||
    isTokenExpired(body.token, Date.now())
  ) {
    throw new PublishReservationError(
      'This Vault returned an invalid upload reservation. Retry or choose another Vault.',
    );
  }
  return { server, artifactId: body.artifactId, token: body.token, ref: null };
}
