import type { PendingDetach } from '@/core/types/endpoint';
import { cleanDisplayText } from '@/utils/display-text';
import { googleIOSConfig } from './youtube-ios-config';

const authorize = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const revokeEndpoint = 'https://oauth2.googleapis.com/revoke';
const userinfo = 'https://openidconnect.googleapis.com/v1/userinfo';
const channels = 'https://www.googleapis.com/youtube/v3/channels';
export const YOUTUBE_READONLY = 'https://www.googleapis.com/auth/youtube.readonly';
const scopes = ['openid', YOUTUBE_READONLY];
const issues = {
  storage: 'Could not read or save Google access on this device. Unlock it and try again.',
  session: 'Open the installation of Pulse that owns this connection.',
  access: 'YouTube access changed. Reconnect and choose the same Google account and channel.',
  cancelled: 'Connection cancelled.',
  unavailable: 'Google is temporarily unavailable. Try again later.',
  'no-accounts': 'Google shared no YouTube channels. Choose an account with a YouTube channel.',
  invalid: 'Pulse could not verify the Google connection. Start a new connection.',
  revocation:
    'Pulse could not confirm revocation. Remove Pulse in your Google Account’s third-party connections, then remove the endpoint from this device.',
};

export class YouTubeError extends Error {
  constructor(readonly kind: keyof typeof issues) {
    super(issues[kind]);
  }
}

type Ports = {
  clientId: string;
  installationId(): string;
  storage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };
  proof(): Promise<{ state: string; verifier: string; challenge: string }>;
  digest(input: string): Promise<string>;
  browse(url: string, redirectUri: string, signal: AbortSignal): Promise<string>;
  request(url: string, init: RequestInit): Promise<Pick<Response, 'status' | 'ok' | 'json'>>;
  now?(): number;
};

type Credential = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  permissions: string[];
};
type Grant = {
  ownerId: string;
  subject: string;
  clientId: string;
  credential: Credential;
  // Preserve the operation that first created a binding, even on duplicate selections.
  attachments: Record<string, string>;
};
type RevocationReceipt = { revoked: true; clientId: string; ownerId: string; grantId: string };
type Channel = { id: string; displayName: string };
export type YouTubeConnection = {
  ownerId: string;
  grantId: string;
  permissions: string[];
  resources: Channel[];
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new YouTubeError('invalid');
  return value as Record<string, unknown>;
}

function opaque(value: unknown): string {
  if (typeof value !== 'string' || !value || /[^!-~]/.test(value) || value.length > 16384)
    throw new YouTubeError('invalid');
  return value;
}

function active(signal: AbortSignal) {
  if (signal.aborted) throw new YouTubeError('cancelled');
}

function readCode(raw: string, redirectUri: string, expectedState: string) {
  if (raw.split('?')[0] !== redirectUri || raw.includes('#')) throw new YouTubeError('invalid');
  const params = new URLSearchParams(raw.slice(redirectUri.length + 1));
  if (
    params.getAll('state').length !== 1 ||
    params.get('state') !== expectedState ||
    params.getAll('iss').length > 1 ||
    (params.has('iss') && params.get('iss') !== 'https://accounts.google.com') ||
    params.has('access_token') ||
    params.has('id_token') ||
    params.has('refresh_token')
  )
    throw new YouTubeError('invalid');
  if (params.has('error')) {
    if (params.has('code') || params.getAll('error').length !== 1)
      throw new YouTubeError('invalid');
    throw new YouTubeError(params.get('error') === 'access_denied' ? 'cancelled' : 'unavailable');
  }
  if (params.getAll('code').length !== 1) throw new YouTubeError('invalid');
  return opaque(params.get('code'));
}

const channelId = /^UC[A-Za-z0-9_-]{22}$/;
const grantIdPattern = /^[0-9a-f]{64}$/;
class RejectedBearer extends YouTubeError {
  constructor() {
    super('access');
  }
}
class InvalidRevokeToken extends YouTubeError {
  constructor() {
    super('revocation');
  }
}

export function createYouTubeClient(p: Ports) {
  const config = googleIOSConfig(p.clientId);
  if (!config) throw new YouTubeError('invalid');
  const { clientId, redirectUri } = config;
  const now = p.now ?? Date.now;
  const grantIdFor = (owner: string, subject: string) =>
    p.digest(JSON.stringify([clientId, owner, subject]));
  function key(id: string) {
    if (!grantIdPattern.test(id)) throw new YouTubeError('invalid');
    return 'pulse.youtube.grant.v1.' + id;
  }

  // A refresh, selection, cleanup or revoke may overlap another operation on the same Keychain item.
  let writes: Promise<unknown> = Promise.resolve();
  function ordered<T>(action: () => Promise<T>) {
    const result = writes.then(action);
    writes = result.catch(() => {});
    return result;
  }
  function owned(owner: string) {
    if (owner !== p.installationId()) throw new YouTubeError('session');
  }
  async function readItem(owner: string, id: string): Promise<Grant | RevocationReceipt | null> {
    owned(owner);
    const name = key(id);
    try {
      const raw = await p.storage.get(name);
      if (raw === null) return null;
      const grant: Grant | RevocationReceipt = JSON.parse(raw);
      if ('revoked' in grant) {
        if (
          grant.revoked === true &&
          grant.clientId === clientId &&
          grant.ownerId === owner &&
          grant.grantId === id
        )
          return grant;
        throw new Error();
      }
      if (
        grant.clientId !== clientId ||
        grant.ownerId !== owner ||
        !grant.subject ||
        (await grantIdFor(owner, grant.subject)) !== id ||
        !grant.attachments ||
        !grant.credential.refreshToken ||
        !grant.credential.accessToken ||
        !Number.isFinite(grant.credential.expiresAt) ||
        !Array.isArray(grant.credential.permissions)
      )
        throw new Error();
      return grant;
    } catch {
      throw new YouTubeError('storage');
    }
  }
  async function stored(owner: string, id: string): Promise<Grant | null> {
    const item = await readItem(owner, id);
    return item && !('revoked' in item) ? item : null;
  }
  async function write(id: string, grant: Grant | RevocationReceipt | null) {
    const name = key(id);
    try {
      if (grant) {
        await p.storage.set(name, JSON.stringify(grant));
        if (
          candidate &&
          !('revoked' in grant) &&
          candidate.subject === grant.subject &&
          candidate.ownerId === grant.ownerId
        ) {
          candidate.credential = grant.credential;
        }
      } else await p.storage.remove(name);
    } catch {
      throw new YouTubeError('storage');
    }
  }

  async function call(url: string, signal: AbortSignal, init: RequestInit) {
    active(signal);
    try {
      const response = await p.request(url, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (url === revokeEndpoint && response.status === 200) return {};
      active(signal);
      const body = await response.json().catch(() => null);
      active(signal);
      if (response.ok) {
        if (url === revokeEndpoint) throw new YouTubeError('unavailable');
        return object(body);
      }
      if (response.status === 400 && body?.error === 'invalid_token' && url === revokeEndpoint)
        throw new InvalidRevokeToken();
      if (response.status === 400 && body?.error === 'invalid_grant')
        throw new YouTubeError('access');
      const reasons = body?.error?.errors;
      if (Array.isArray(reasons) && reasons.some((e) => e?.reason === 'youtubeSignupRequired'))
        throw new YouTubeError('no-accounts');
      if (response.status === 401) throw new RejectedBearer();
      if (
        response.status === 403 &&
        Array.isArray(reasons) &&
        reasons.some((e) =>
          [
            'insufficientPermissions',
            'authenticatedUserAccountClosed',
            'authenticatedUserAccountSuspended',
            'channelClosed',
            'channelSuspended',
            'channelForbidden',
          ].includes(e?.reason),
        )
      )
        throw new YouTubeError('access');
      throw new YouTubeError('unavailable');
    } catch (error) {
      active(signal);
      throw error instanceof YouTubeError ? error : new YouTubeError('unavailable');
    }
  }
  function post(url: string, fields: Record<string, string>, signal: AbortSignal) {
    return call(url, signal, {
      method: 'POST',
      body: new URLSearchParams(fields).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  }
  function get(url: string, token: string, signal: AbortSignal) {
    return call(url, signal, { method: 'GET', headers: { Authorization: 'Bearer ' + token } });
  }
  function credential(data: Record<string, unknown>, prior?: Credential): Credential {
    if (
      String(data.token_type).toLowerCase() !== 'bearer' ||
      typeof data.expires_in !== 'number' ||
      !Number.isSafeInteger(data.expires_in) ||
      data.expires_in <= 0
    )
      throw new YouTubeError('invalid');
    const permissions =
      data.scope === undefined && prior
        ? prior.permissions
        : typeof data.scope === 'string'
          ? data.scope.split(/\s+/)
          : [];
    if (!scopes.every((scope) => permissions.includes(scope))) throw new YouTubeError('access');
    return {
      accessToken: opaque(data.access_token),
      refreshToken:
        data.refresh_token === undefined ? (prior?.refreshToken ?? '') : opaque(data.refresh_token),
      expiresAt: now() + data.expires_in * 1000,
      permissions: [...new Set(permissions.filter(Boolean))],
    };
  }
  async function subject(accessToken: string, signal: AbortSignal) {
    return opaque((await get(userinfo, accessToken, signal)).sub);
  }
  async function list(accessToken: string, signal: AbortSignal) {
    const resources = new Map<string, Channel>();
    const pages = new Set<string>();
    let page = '';
    do {
      if (pages.has(page)) throw new YouTubeError('invalid');
      pages.add(page);
      const query = new URLSearchParams({
        part: 'snippet',
        mine: 'true',
        maxResults: '50',
        fields: 'items(id,snippet/title),nextPageToken',
      });
      if (page) query.set('pageToken', page);
      const data = await get(channels + '?' + query, accessToken, signal);
      if (!Array.isArray(data.items)) throw new YouTubeError('invalid');
      for (const item of data.items) {
        const id = opaque(item?.id);
        const displayName = cleanDisplayText(item?.snippet?.title, 100);
        if (!channelId.test(id) || !displayName) throw new YouTubeError('invalid');
        resources.set(id, { id, displayName });
      }
      page = data.nextPageToken === undefined ? '' : opaque(data.nextPageToken);
    } while (page);
    if (!resources.size) throw new YouTubeError('no-accounts');
    return [...resources.values()];
  }
  async function inspect(grant: Grant, save: () => Promise<void>, signal: AbortSignal) {
    if (grant.credential.expiresAt > now() + 60000) {
      try {
        return await list(grant.credential.accessToken, signal);
      } catch (error) {
        if (!(error instanceof RejectedBearer)) throw error;
      }
    }
    const fresh = credential(
      await post(
        tokenEndpoint,
        {
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: grant.credential.refreshToken,
        },
        signal,
      ),
      grant.credential,
    );
    // Bind rotated credentials to their verified subject before saving or requesting channels.
    if ((await subject(fresh.accessToken, signal)) !== grant.subject)
      throw new YouTubeError('access');
    grant.credential = fresh;
    await save();
    return list(fresh.accessToken, signal);
  }
  function connection(grantId: string, grant: Grant, resources: Channel[]): YouTubeConnection {
    return {
      ownerId: grant.ownerId,
      grantId,
      permissions: [...grant.credential.permissions],
      resources,
    };
  }
  function contains(resources: Channel[], id: string) {
    if (!resources.some((r) => r.id === id)) throw new YouTubeError('access');
  }

  // Only the current review can bind a channel. Cancel, a newer review, and revoke invalidate it.
  let generation = 0;
  let candidate: Grant | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  function clearOffer() {
    clearTimeout(expiryTimer);
    ++generation;
    candidate = null;
  }

  return {
    authority: 'https://accounts.google.com/' + clientId,
    owner: async () => p.installationId(),
    async connect(signal: AbortSignal, expectedOwnerId?: string) {
      active(signal);
      const ownerId = p.installationId();
      if (expectedOwnerId !== undefined) owned(expectedOwnerId);
      clearOffer();
      const current = generation;
      const proof = await p.proof();
      const query = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: scopes.join(' '),
        access_type: 'offline',
        prompt: 'select_account consent',
        state: proof.state,
        code_challenge: proof.challenge,
        code_challenge_method: 'S256',
      });
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
      let raw: string;
      try {
        active(deadline);
        raw = await p.browse(authorize + '?' + query, redirectUri, deadline);
      } catch (error) {
        active(deadline);
        throw error instanceof YouTubeError ? error : new YouTubeError('unavailable');
      }
      active(deadline);
      const code = readCode(raw, redirectUri, proof.state);
      return ordered(async () => {
        if (current !== generation) throw new YouTubeError('cancelled');
        const issued = credential(
          await post(
            tokenEndpoint,
            {
              grant_type: 'authorization_code',
              client_id: clientId,
              redirect_uri: redirectUri,
              code_verifier: proof.verifier,
              code,
            },
            signal,
          ),
        );
        const sub = await subject(issued.accessToken, signal);
        const grantId = await grantIdFor(ownerId, sub);
        const existing = await stored(ownerId, grantId);
        issued.refreshToken ||= existing?.credential.refreshToken ?? '';
        if (!issued.refreshToken) throw new YouTubeError('access');
        const grant: Grant = {
          clientId,
          ownerId,
          subject: sub,
          credential: issued,
          attachments: existing?.attachments ?? {},
        };
        // Reauthorization may rotate an existing channel's credentials even if this picker is cancelled.
        if (existing) await write(grantId, grant);
        const resources = await list(issued.accessToken, signal);
        active(signal);
        if (current !== generation) throw new YouTubeError('cancelled');
        // Only the latest stored record can supply existing bindings after a pending detach.
        candidate = { ...grant, attachments: {} };
        const expires = now() + 300000;
        const cancel = () => {
          if (generation === current) clearOffer();
        };
        expiryTimer = setTimeout(cancel, 300000);
        return {
          ...connection(grantId, grant, resources),
          cancel,
          attach(id: string, saveSignal: AbortSignal, operationId: string) {
            return ordered(async () => {
              active(saveSignal);
              if (now() >= expires) cancel();
              if (current !== generation || !candidate) throw new YouTubeError('cancelled');
              const selected = candidate;
              contains(resources, id);
              opaque(operationId);
              const saved = await stored(ownerId, grantId);
              const work = saved ?? selected;
              const verified = await inspect(
                work,
                () => (saved ? write(grantId, work) : Promise.resolve()),
                saveSignal,
              );
              contains(verified, id);
              active(saveSignal);
              if (current !== generation) throw new YouTubeError('cancelled');
              const attachments = {
                ...work.attachments,
                [id]: work.attachments[id] ?? operationId,
              };
              await write(grantId, { ...work, attachments });
              cancel();
              return connection(grantId, work, verified);
            });
          },
        };
      });
    },
    check(owner: string, grantId: string, id: string, signal: AbortSignal) {
      return ordered(async () => {
        active(signal);
        const grant = await stored(owner, grantId);
        if (!grant || !channelId.test(id) || !Object.hasOwn(grant.attachments, id))
          throw new YouTubeError('access');
        const verified = await inspect(grant, () => write(grantId, grant), signal);
        contains(verified, id);
        return connection(grantId, grant, verified);
      });
    },
    detach(
      pending: Pick<PendingDetach, 'ownerId' | 'remoteGrantId' | 'resourceId' | 'id' | 'kind'>,
      signal: AbortSignal,
    ) {
      return ordered(async () => {
        active(signal);
        const { ownerId, remoteGrantId, resourceId } = pending;
        const grant = await stored(ownerId, remoteGrantId);
        if (!grant || !Object.hasOwn(grant.attachments, resourceId)) return;
        if (pending.kind === 'select' && grant.attachments[resourceId] !== pending.id) return;
        delete grant.attachments[resourceId];
        await write(remoteGrantId, Object.keys(grant.attachments).length ? grant : null);
      });
    },
    revoke(owner: string, grantId: string, signal: AbortSignal) {
      return ordered(async () => {
        active(signal);
        const grant = await readItem(owner, grantId);
        if (!grant) throw new YouTubeError('revocation');
        if ('revoked' in grant) return;
        clearOffer();
        try {
          await post(revokeEndpoint, { token: grant.credential.refreshToken }, signal);
        } catch (error) {
          if (!(error instanceof InvalidRevokeToken)) throw error;
          await post(revokeEndpoint, { token: grant.credential.accessToken }, signal);
        }
        // SQLite updates the affected endpoints next. A retry can finish that transaction
        // after a restart without credentials or another Google revocation.
        await write(grantId, { revoked: true, clientId, ownerId: owner, grantId });
      });
    },
  };
}
