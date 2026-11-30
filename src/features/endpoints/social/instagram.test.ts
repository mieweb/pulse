import { randomBytes, createHash } from 'node:crypto';
import { createSocialBroker } from '../../../../services/social-broker/broker.mjs';
import { expect, it, jest } from '@jest/globals';

import {
  brokerBaseUrl,
  createInstagramClient,
  INSTAGRAM_CALLBACK,
  type BrokerSession,
} from './instagram';

const base = 'https://account.example/services/pulse';
const sample = {
  ownerId: 'owner',
  grantId: 'grant',
  permissions: ['instagram_basic', 'instagram_manage_messages'],
  resources: [{ id: '3201', displayName: '@studio' }],
};
function setup(failToSave = false) {
  let session: BrokerSession | null = null;
  let state = 0;
  const browse = jest.fn(
    async (_url: string, _signal: AbortSignal) =>
      INSTAGRAM_CALLBACK + '?result=one-use-result&state=state' + state,
  );
  const request = jest.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(base.length);
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    switch (path) {
      case '/session/redeem':
        expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
        return Response.json({
          ownerId: 'owner',
          token: 'broker-bearer',
          expiresAt: Date.now() + 60000,
        });
      case '/instagram/start':
        return Response.json({ ticket: 'browser-ticket' });
      case '/instagram/complete':
      case '/instagram/check':
      case '/instagram/attach':
        return Response.json(sample);
      case '/session/check':
        return Response.json({ ownerId: 'owner' });
      default:
        return Response.json({});
    }
  });
  const client = createInstagramClient({
    baseUrl: base,
    installationId: () => 'phone-one',
    getSession: async () => session,
    setSession: async (value) => {
      if (failToSave) throw new Error('Keychain unavailable');
      session = value;
    },
    clearSession: async (token) => {
      if (session?.token === token) session = null;
    },
    proof: async () => {
      state++;
      return {
        state: 'state' + state,
        verifier: 'verifier' + state,
        challenge: 'challenge' + state,
      };
    },
    browse,
    request,
  });
  return { client, request, browse, signal: new AbortController().signal };
}

it('signs in through the configured browser origin, selects the verified Instagram identity and isolates the broker bearer', async () => {
  const { client, browse, request, signal } = setup();
  expect(await client.owner()).toBeNull();
  expect(await client.connect(signal)).toEqual(sample);
  expect(await client.owner()).toBe('owner');
  expect(browse.mock.calls.map(([url]) => new URL(url).origin)).toEqual([
    new URL(base).origin,
    new URL(base).origin,
  ]);
  expect(browse.mock.calls[0][0]).toContain('installation=phone-one');
  expect(JSON.stringify(browse.mock.calls)).not.toMatch(/verifier|broker-bearer/);
  expect(await client.attach('owner', 'grant', '3201', signal, 'fixture-operation')).toEqual(
    sample,
  );
  expect(await client.check('owner', 'grant', '3201', signal)).toEqual(sample);
  await client.detach('owner', 'grant', '3201', signal, 'fixture-operation');
  await client.revoke('owner', 'grant', signal);
  for (const [url, init] of request.mock.calls.filter(
    ([url]) => !url.endsWith('/session/redeem'),
  )) {
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer broker-bearer');
    expect(url.startsWith(base + '/')).toBe(true);
  }
  const calls = request.mock.calls.length;
  await expect(client.check('other', 'grant', '3201', signal)).rejects.toMatchObject({
    kind: 'session',
  });
  expect(request).toHaveBeenCalledTimes(calls);
});

it('retires the new broker bearer and never starts Meta authorization when secure storage fails', async () => {
  const { client, browse, request, signal } = setup(true);
  await expect(client.connect(signal)).rejects.toMatchObject({ kind: 'storage' });
  expect(await client.owner()).toBeNull();
  expect(browse).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.map(([url]) => url.slice(base.length))).toEqual([
    '/session/redeem',
    '/session/logout',
  ]);
});

it.each([
  'pulsecam://auth/instagram?result=r&state=wrong',
  'pulsecam://auth/instagram?state=state1&result=a&result=b',
  'pulsecam://auth/instagram?state=state1&result=a&access_token=secret',
  'pulsecam://auth/elsewhere?result=r&state=state1',
  'pulsecam://auth/instagram?result=r&state=state1#token=private',
])('rejects unbound, duplicate or misrouted browser returns before redeeming', async (raw) => {
  const { client, browse, request, signal } = setup();
  browse.mockResolvedValueOnce(raw);
  await expect(client.connect(signal)).rejects.toMatchObject({ kind: 'invalid' });
  expect(request).not.toHaveBeenCalled();
});

it('rejects a late callback after cancel, clears rejected sessions and never shows upstream diagnostics', async () => {
  const { client, browse, request, signal } = setup();
  const ctl = new AbortController();
  browse.mockImplementationOnce(async () => {
    ctl.abort();
    return INSTAGRAM_CALLBACK + '?result=r&state=state1';
  });
  await expect(client.connect(ctl.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  expect(request).not.toHaveBeenCalled();
  await client.connect(signal);
  request.mockResolvedValueOnce(
    Response.json({ error: 'private upstream traceback' }, { status: 503 }),
  );
  await expect(client.check('owner', 'grant', '3201', signal)).rejects.toMatchObject({
    kind: 'unavailable',
  });
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await client.owner()).toBeNull();
  await expect(
    client.attach('owner', 'grant', '3201', signal, 'fixture-operation'),
  ).rejects.toMatchObject({
    kind: 'session',
  });
});

it('rejects the wrong grant, account, owner, empty resource list and missing permissions', async () => {
  const { client, request, signal } = setup();
  await client.connect(signal);
  for (const [patch, kind] of [
    [{ grantId: 'wrong' }, 'access'],
    [{ resources: [{ id: 'other', displayName: '@other' }] }, 'access'],
    [{ ownerId: 'other' }, 'invalid'],
    [{ resources: [] }, 'no-accounts'],
    [{ permissions: [] }, 'access'],
  ] as const) {
    request.mockResolvedValueOnce(Response.json({ ...sample, ...patch }));
    await expect(client.check('owner', 'grant', '3201', signal)).rejects.toMatchObject({ kind });
  }
  expect(brokerBaseUrl('https://user:password@bad.example')).toBeNull();
  expect(brokerBaseUrl('http://bad.example')).toBeNull();
});

it('restores a host session without Instagram consent and signs out offline', async () => {
  const { client, browse, request, signal } = setup();
  await client.signIn(signal);
  expect(browse.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    '/services/pulse/session/browser',
  ]);
  expect(await client.owner()).toBe('owner');
  request.mockRejectedValueOnce(new Error('no network'));
  await client.signOut();
  expect(await client.owner()).toBeNull();
});

it('runs the mobile client against the actual host-mounted broker, including a denied second authorization', async () => {
  const resources = [{ id: '7001', displayName: '@team' }];
  const grant = {
    token: 'fixture-provider-only',
    configId: '123',
    businessId: '456',
    resources,
    permissions: ['instagram_basic', 'instagram_manage_messages'],
  };
  const broker = createSocialBroker({
    filename: ':memory:',
    key: randomBytes(32),
    baseUrl: base,
    browserSession: () => ({
      ownerId: 'fixture-owner',
      sessionId: 'host-session',
      expiresAt: Date.now() + 3600000,
    }),
    sessionActive: async (owner: string, session: string) =>
      owner === 'fixture-owner' && session === 'host-session',
    meta: {
      exchange: async () => grant,
      inspect: async () => grant,
      accessEnded: async () => false,
      loginUrl: (state: string) => 'https://www.facebook.com/dialog/oauth?state=' + state,
    },
  });
  const nonce = () => randomBytes(32).toString('base64url');
  const signal = new AbortController().signal;
  let session: BrokerSession | null = null;
  let deny = false;
  const client = createInstagramClient({
    baseUrl: base,
    getSession: async () => session,
    setSession: async (value) => {
      session = value;
    },
    clearSession: async () => {
      session = null;
    },
    installationId: () => 'fixture-install',
    proof: async () => {
      const verifier = nonce();
      return {
        verifier,
        state: nonce(),
        challenge: createHash('sha256').update(verifier).digest('base64url'),
      };
    },
    request: (url, init) => broker.handle(new Request(url, init)),
    browse: async (url) => {
      let res = await broker.handle(new Request(url));
      const next = new URL(res.headers.get('location')!);
      if (next.origin === 'https://www.facebook.com') {
        const q = new URLSearchParams({
          state: next.searchParams.get('state')!,
          ...(deny ? { error: 'access_denied' } : { code: 'fixture-code' }),
        });
        res = await broker.handle(new Request(base + '/instagram/callback?' + q));
      }
      return res.headers.get('location')!;
    },
  });
  try {
    const { grantId, ownerId } = await client.connect(signal);
    expect(await client.owner()).toBe(ownerId);
    expect(
      (await client.attach(ownerId, grantId, '7001', signal, 'fixture-operation')).resources,
    ).toEqual(resources);
    deny = true;
    await expect(client.connect(signal, ownerId)).rejects.toMatchObject({ kind: 'cancelled' });
    expect((await client.check(ownerId, grantId, '7001', signal)).resources).toEqual(resources);
    await client.detach(ownerId, grantId, '7001', signal, 'fixture-operation');
  } finally {
    broker.close();
  }
});
