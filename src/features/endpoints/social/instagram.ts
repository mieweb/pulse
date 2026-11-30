import type { PendingDetach } from '@/core/types/endpoint';
import { cleanDisplayText } from '@/utils/display-text';

export const INSTAGRAM_CALLBACK = 'pulsecam://auth/instagram';

const issues = {
  storage: 'Could not save sign-in on this device. Unlock it and try again.',
  session: 'Sign in to the account that owns this connection and try again.',
  access: 'Instagram access has changed. Reconnect and choose the same professional account.',
  cancelled: 'Connection cancelled.',
  unavailable: 'The connection service is unavailable. Try again when you are online.',
  'no-accounts': 'No eligible Instagram professional accounts were shared with Pulse.',
  invalid: 'Pulse could not verify the connection. Start a new connection.',
  'manual-revocation':
    'Remove the app in Meta Business Settings → Integrations → Connected apps, then verify revocation here.',
};

export class InstagramError extends Error {
  constructor(readonly kind: keyof typeof issues) {
    super(issues[kind]);
  }
}

export type BrokerSession = { ownerId: string; token: string; expiresAt: number };
export type InstagramConnection = {
  grantId: string;
  ownerId: string;
  permissions: string[];
  resources: { id: string; displayName: string }[];
};

type Proof = { state: string; verifier: string; challenge: string };
type Ports = {
  baseUrl: string;
  installationId(): string;
  getSession(): Promise<BrokerSession | null>;
  setSession(session: BrokerSession): Promise<void>;
  clearSession(token: string): Promise<void>;
  proof(): Promise<Proof>;
  browse(url: string, signal: AbortSignal): Promise<string>;
  request(url: string, init: RequestInit): Promise<Pick<Response, 'ok' | 'status' | 'json'>>;
};

const opaque = /^[A-Za-z0-9_-]{1,256}$/;
function field(value: unknown): string {
  if (typeof value !== 'string' || !opaque.test(value)) throw new InstagramError('invalid');
  return value;
}

function readCallback(raw: string, state: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InstagramError('invalid');
  }
  if (
    raw.split('?')[0] !== INSTAGRAM_CALLBACK ||
    url.hash ||
    [...url.searchParams.keys()].sort().join(',') !== 'result,state' ||
    url.searchParams.get('state') !== state
  )
    throw new InstagramError('invalid');
  return field(url.searchParams.get('result'));
}

function readConnection(data: Record<string, unknown>, owner: string): InstagramConnection {
  if (data.ownerId !== owner || !Array.isArray(data.permissions) || !Array.isArray(data.resources))
    throw new InstagramError('invalid');
  const permissions = data.permissions.map(field);
  if (!permissions.includes('instagram_basic')) throw new InstagramError('access');
  const resources = data.resources.map((resource: unknown) => {
    if (
      !resource ||
      typeof resource !== 'object' ||
      !('id' in resource) ||
      !('displayName' in resource) ||
      typeof resource.displayName !== 'string'
    )
      throw new InstagramError('invalid');
    const displayName = cleanDisplayText(resource.displayName, 100);
    if (!displayName) throw new InstagramError('invalid');
    return { id: field(resource.id), displayName };
  });
  if (resources.length === 0) throw new InstagramError('no-accounts');
  return { grantId: field(data.grantId), ownerId: owner, permissions, resources };
}

export function brokerBaseUrl(raw: string | undefined) {
  if (!raw || /[\s\\?#]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && url.hostname)
      return url.href.replace(/\/$/, '');
  } catch {}
  return null;
}

export function createInstagramClient(p: Ports) {
  const baseUrl = brokerBaseUrl(p.baseUrl);
  if (!baseUrl) throw new InstagramError('invalid');
  const usableSession = async () => {
    const session = await p.getSession();
    return session && session.expiresAt > Date.now() ? session : null;
  };

  async function call(
    path: string,
    body: object,
    session: BrokerSession | null,
    signal: AbortSignal,
  ) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    try {
      const response = await p.request(baseUrl + path, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: deadline,
        headers: {
          'Content-Type': 'application/json',
          ...(session ? { Authorization: 'Bearer ' + session.token } : {}),
        },
        body: JSON.stringify(body),
      });
      if (response.status === 401) {
        if (session) await p.clearSession(session.token);
        throw new InstagramError('session');
      }
      const data = (await response.json()) as Record<string, unknown>;
      if (!data || typeof data !== 'object') throw new InstagramError('invalid');
      if (!response.ok) {
        const error = data.error;
        throw new InstagramError(
          typeof error === 'string' && Object.hasOwn(issues, error)
            ? (error as keyof typeof issues)
            : 'unavailable',
        );
      }
      if (signal.aborted) throw new InstagramError('cancelled');
      return data;
    } catch (error) {
      if (signal.aborted) throw new InstagramError('cancelled');
      throw error instanceof InstagramError ? error : new InstagramError('unavailable');
    }
  }

  async function browse(path: string, proof: Proof, signal: AbortSignal) {
    if (signal.aborted) throw new InstagramError('cancelled');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
    const raw = await p.browse(baseUrl + path, deadline);
    if (deadline.aborted) throw new InstagramError('cancelled');
    return readCallback(raw, proof.state);
  }

  // Drop a newly issued bearer if its local save is interrupted or the user signs out.
  // If the broker is offline, the host session and bounded bearer expiry still apply.
  function retire(session: BrokerSession) {
    void call('/session/logout', {}, session, AbortSignal.timeout(5000)).catch(() => {});
  }

  let sessionGeneration = 0;
  async function login(signal: AbortSignal) {
    const generation = ++sessionGeneration;
    const proof = await p.proof();
    const query = new URLSearchParams({
      state: proof.state,
      challenge: proof.challenge,
      installation: p.installationId(),
    });
    const result = await browse('/session/browser?' + query, proof, signal);
    const data = await call('/session/redeem', { result, verifier: proof.verifier }, null, signal);
    const session = {
      ownerId: field(data.ownerId),
      token: field(data.token),
      expiresAt: Number(data.expiresAt),
    };
    if (!Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now())
      throw new InstagramError('invalid');
    try {
      if (generation !== sessionGeneration || signal.aborted) throw new InstagramError('cancelled');
      await p.setSession(session);
      if (generation !== sessionGeneration || signal.aborted) throw new InstagramError('cancelled');
    } catch (error) {
      retire(session);
      await p.clearSession(session.token).catch(() => {});
      throw error instanceof InstagramError ? error : new InstagramError('storage');
    }
    return session;
  }

  async function withGrant(
    action: string,
    ownerId: string,
    grantId: string,
    resourceId: string | undefined,
    signal: AbortSignal,
    operationId?: string,
  ) {
    const session = await usableSession();
    if (!session || session.ownerId !== ownerId) throw new InstagramError('session');
    const data = await call(
      '/instagram/' + action,
      { grantId, resourceId, operationId },
      session,
      signal,
    );
    if ((await usableSession())?.token !== session.token) throw new InstagramError('session');
    return data;
  }

  async function resource(
    action: string,
    owner: string,
    grant: string,
    id: string,
    signal: AbortSignal,
    operationId?: string,
  ) {
    const result = readConnection(
      await withGrant(action, owner, grant, id, signal, operationId),
      owner,
    );
    if (result.grantId !== grant || !result.resources.some((r) => r.id === id))
      throw new InstagramError('access');
    return result;
  }

  // Concurrent rows share one check. A disconnected phone can still remove its own local
  // endpoints during an unexpired session. A confirmed host sign-out immediately clears it.
  let checking: Promise<string | null> | null = null;
  function currentOwner() {
    checking ??= (async () => {
      const session = await usableSession();
      if (!session) return null;
      try {
        const data = await call('/session/check', {}, session, AbortSignal.timeout(2500));
        if (data.ownerId !== session.ownerId) return null;
      } catch (error) {
        if (
          !(error instanceof InstagramError) ||
          !['unavailable', 'cancelled'].includes(error.kind)
        )
          return null;
      }
      return (await usableSession())?.token === session.token ? session.ownerId : null;
    })().finally(() => {
      checking = null;
    });
    return checking;
  }

  return {
    baseUrl,
    owner: currentOwner,
    async signIn(signal: AbortSignal) {
      await login(signal);
    },
    async signOut(signal?: AbortSignal) {
      if (signal?.aborted) throw new InstagramError('cancelled');
      const session = await p.getSession();
      if (signal?.aborted) throw new InstagramError('cancelled');
      ++sessionGeneration;
      if (!session) return;
      await p.clearSession(session.token);
      retire(session);
    },
    async connect(signal: AbortSignal, expectedOwnerId?: string) {
      const session = (await usableSession()) ?? (await login(signal));
      if (expectedOwnerId && expectedOwnerId !== session.ownerId)
        throw new InstagramError('session');
      const proof = await p.proof();
      const { ticket } = await call(
        '/instagram/start',
        { state: proof.state, challenge: proof.challenge },
        session,
        signal,
      );
      const result = await browse('/instagram/browser?ticket=' + field(ticket), proof, signal);
      const data = await call(
        '/instagram/complete',
        { result, verifier: proof.verifier },
        session,
        signal,
      );
      if ((await usableSession())?.token !== session.token) throw new InstagramError('session');
      return readConnection(data, session.ownerId);
    },
    attach: (owner: string, grant: string, id: string, signal: AbortSignal, operationId: string) =>
      resource('select', owner, grant, id, signal, field(operationId)),
    check: (owner: string, grant: string, id: string, signal: AbortSignal) =>
      resource('check', owner, grant, id, signal),
    async detach(
      pending: Pick<PendingDetach, 'ownerId' | 'remoteGrantId' | 'resourceId' | 'id' | 'kind'>,
      signal: AbortSignal,
    ) {
      const action = pending.kind === 'select' ? 'cancel-attach' : 'detach';
      await withGrant(
        action,
        pending.ownerId,
        pending.remoteGrantId,
        pending.resourceId,
        signal,
        field(pending.id),
      );
    },
    async revoke(owner: string, grant: string, signal: AbortSignal) {
      await withGrant('revoke', owner, grant, undefined, signal);
    },
  };
}

export type InstagramClient = ReturnType<typeof createInstagramClient>;
