import { expect, it, jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { createYouTubeClient, YOUTUBE_READONLY } from './youtube-google';

const clientId = '12345-fixture.apps.googleusercontent.com';
const redirect = 'com.googleusercontent.apps.12345-fixture:/oauthredirect';
const owner = 'fixture-phone';
const sub = '12345678';
const first = 'UC' + 'a'.repeat(22);
const second = 'UC' + 'b'.repeat(22);
const scopes = 'openid ' + YOUTUBE_READONLY;
const signal = new AbortController().signal;
const error = (reason: string, status: number) => Response.json({ error: reason }, { status });
const channel = (id: string) => ({ id, snippet: { title: id === first ? 'Studio' : 'Day two' } });

function fixture() {
  const items = new Map<string, string>();
  let time = 100000;
  const storage = {
    get: async (key: string) => items.get(key) ?? null,
    set: jest.fn(async (key: string, value: string) => {
      items.set(key, value);
    }),
    remove: async (key: string) => {
      items.delete(key);
    },
  };
  const browse = jest.fn(
    async (_url: string, uri: string, _signal: AbortSignal) =>
      uri + '?state=state&scope=ignored&code=4%2Fonce&iss=https%3A%2F%2Faccounts.google.com',
  );
  const exchange = jest.fn(async () =>
    Response.json({
      access_token: 'access-initial',
      refresh_token: 'offline-initial',
      token_type: 'Bearer',
      expires_in: 3600,
      scope: scopes,
    }),
  );
  const refresh = jest.fn(async () =>
    Response.json({
      access_token: 'access-refreshed',
      token_type: 'Bearer',
      expires_in: 3600,
    }),
  );
  const identity = jest.fn(async () => Response.json({ sub }));
  const list = jest.fn(async (url: URL) =>
    Response.json(
      url.searchParams.has('pageToken')
        ? { items: [channel(second)] }
        : { items: [channel(first)], nextPageToken: 'next+/' },
    ),
  );
  const revoke = jest.fn(async () => new Response(null, { status: 200 }));
  const request = jest.fn(async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    expect(url.searchParams.has('access_token')).toBe(false);
    const form = new URLSearchParams(init.body as string);
    switch (url.origin + url.pathname) {
      case 'https://oauth2.googleapis.com/token':
        expect(init.method).toBe('POST');
        expect(form.has('client_secret')).toBe(false);
        return form.get('grant_type') === 'refresh_token' ? refresh() : exchange();
      case 'https://openidconnect.googleapis.com/v1/userinfo':
        return identity();
      case 'https://www.googleapis.com/youtube/v3/channels':
        expect(url.searchParams.get('mine')).toBe('true');
        expect(init.method).toBe('GET');
        return list(url);
      case 'https://oauth2.googleapis.com/revoke':
        return revoke();
      default:
        throw new Error('Unexpected network destination.');
    }
  });
  const ports = {
    clientId,
    installationId: () => owner,
    storage,
    now: () => time,
    digest: async (input: string) => createHash('sha256').update(input).digest('hex'),
    proof: async () => ({ state: 'state', verifier: 'verifier', challenge: 'challenge' }),
    browse,
    request,
  };
  const client = createYouTubeClient(ports);
  async function attach(id = first, marker = 'original') {
    const offer = await client.connect(signal, owner);
    return offer.attach(id, signal, marker);
  }
  return {
    items,
    ports,
    client,
    browse,
    request,
    exchange,
    refresh,
    identity,
    list,
    revoke,
    attach,
    elapse(seconds: number) {
      time += seconds * 1000;
    },
  };
}

it('uses a native public-client PKCE exchange and enumerates Google-owned channels across pages', async () => {
  const f = fixture();
  const offer = await f.client.connect(signal);
  expect(await f.client.owner()).toBe(owner);
  const auth = new URL(f.browse.mock.calls[0][0]);
  expect(auth.origin + auth.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(Object.fromEntries(auth.searchParams)).toEqual({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: scopes,
    access_type: 'offline',
    prompt: 'select_account consent',
    state: 'state',
    code_challenge: 'challenge',
    code_challenge_method: 'S256',
  });
  expect(f.browse.mock.calls[0][1]).toBe(redirect);
  expect(
    Object.fromEntries(new URLSearchParams(f.request.mock.calls[0][1].body as string)),
  ).toEqual({
    grant_type: 'authorization_code',
    client_id: clientId,
    redirect_uri: redirect,
    code_verifier: 'verifier',
    code: '4/once',
  });
  for (const [, init] of f.request.mock.calls.slice(1))
    expect(init.headers).toEqual({ Authorization: 'Bearer access-initial' });
  expect(f.list.mock.calls[1][0].searchParams.get('pageToken')).toBe('next+/');
  expect(offer.resources).toEqual([
    { id: first, displayName: 'Studio' },
    { id: second, displayName: 'Day two' },
  ]);
  expect(offer.grantId).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(offer)).not.toMatch(/access-initial|offline-initial|12345678|verifier/);
  expect(f.items.size).toBe(0);
  await expect(offer.attach('invented', signal, 'marker')).rejects.toMatchObject({
    kind: 'access',
  });
  await offer.attach(second, signal, 'marker');
  expect(f.items.size).toBe(1);
  const resumed = createYouTubeClient(f.ports);
  await expect(resumed.check(owner, offer.grantId, second, signal)).resolves.toMatchObject({
    permissions: ['openid', YOUTUBE_READONLY],
  });
  await expect(resumed.check(owner, offer.grantId, first, signal)).rejects.toMatchObject({
    kind: 'access',
  });
});

it.each([
  [redirect + '?state=other&code=x', 'invalid'],
  [redirect + '?state=state&code=a&code=b', 'invalid'],
  [redirect + '?state=state&state=state&code=x', 'invalid'],
  [redirect + '?state=state&code=x#', 'invalid'],
  [redirect + '?state=state&code=x&iss=https://elsewhere.example', 'invalid'],
  [redirect + '?state=state&code=x&access_token=unexpected', 'invalid'],
  ['pulsecam://auth/instagram?state=state&code=x', 'invalid'],
  [redirect.replace(':/', '://') + '?state=state&code=x', 'invalid'],
  [redirect + '?state=state&error=access_denied', 'cancelled'],
])('refuses invalid or denied browser return %s before exchanging the code', async (url, kind) => {
  const f = fixture();
  f.browse.mockResolvedValueOnce(url);
  await expect(f.client.connect(signal)).rejects.toMatchObject({ kind });
  expect(f.request).not.toHaveBeenCalled();
});

it('rejects cancelled and expired offers, missing scopes, and accounts without channels', async () => {
  const f = fixture();
  const cancelled = await f.client.connect(signal);
  cancelled.cancel();
  await expect(cancelled.attach(first, signal, 'ignored')).rejects.toMatchObject({
    kind: 'cancelled',
  });
  const expired = await f.client.connect(signal);
  f.elapse(301);
  await expect(expired.attach(first, signal, 'ignored')).rejects.toMatchObject({
    kind: 'cancelled',
  });
  f.exchange.mockResolvedValueOnce(
    Response.json({
      access_token: 'access',
      refresh_token: 'offline',
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'openid',
    }),
  );
  await expect(f.client.connect(signal)).rejects.toMatchObject({ kind: 'access' });
  f.list.mockResolvedValueOnce(Response.json({ items: [] }));
  await expect(f.client.connect(signal)).rejects.toMatchObject({ kind: 'no-accounts' });
  f.list.mockResolvedValueOnce(
    Response.json({ error: { errors: [{ reason: 'youtubeSignupRequired' }] } }, { status: 401 }),
  );
  await expect(f.client.connect(signal)).rejects.toMatchObject({ kind: 'no-accounts' });
  expect(f.items.size).toBe(0);
});

it('isolates verified Google subjects, installations and clients when reconsent omits a refresh token', async () => {
  const f = fixture();
  const saved = await f.attach();
  f.exchange.mockImplementation(async () =>
    Response.json({
      access_token: 'new-access',
      token_type: 'Bearer',
      expires_in: 3600,
      scope: scopes,
    }),
  );
  const again = await f.client.connect(signal);
  expect(again.grantId).toBe(saved.grantId);
  again.cancel();
  expect([...f.items.values()][0]).toContain('offline-initial');
  f.identity.mockResolvedValueOnce(Response.json({ sub: 'another-account' }));
  await expect(f.client.connect(signal)).rejects.toMatchObject({ kind: 'access' });
  await expect(
    createYouTubeClient({ ...f.ports, installationId: () => 'other-phone' }).connect(signal),
  ).rejects.toMatchObject({ kind: 'access' });
  await expect(
    createYouTubeClient({ ...f.ports, clientId: '777-other.apps.googleusercontent.com' }).connect(
      signal,
    ),
  ).rejects.toMatchObject({ kind: 'access' });
  const calls = f.request.mock.calls.length;
  await expect(f.client.check('other-phone', saved.grantId, first, signal)).rejects.toMatchObject({
    kind: 'session',
  });
  expect(f.request).toHaveBeenCalledTimes(calls);
  expect(f.items.size).toBe(1);
});

it('refreshes only once on a rejected bearer and preserves rotated tokens through later YouTube outages', async () => {
  const f = fixture();
  const { grantId } = await f.attach();
  f.list.mockResolvedValueOnce(error('invalid_token', 401));
  f.refresh.mockResolvedValueOnce(
    Response.json({
      access_token: 'renewed',
      refresh_token: 'rotated',
      token_type: 'Bearer',
      expires_in: 3600,
    }),
  );
  f.list.mockResolvedValueOnce(
    Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 }),
  );
  await expect(f.client.check(owner, grantId, first, signal)).rejects.toMatchObject({
    kind: 'unavailable',
  });
  expect([...f.items.values()][0]).toContain('rotated');
  f.elapse(3700);
  await Promise.all([
    f.client.check(owner, grantId, first, signal),
    f.client.check(owner, grantId, first, signal),
  ]);
  const refreshCalls = f.request.mock.calls
    .map(([, i]) => new URLSearchParams(i.body as string))
    .filter((q) => q.get('grant_type') === 'refresh_token');
  expect(refreshCalls.map((q) => q.get('refresh_token'))).toEqual(['offline-initial', 'rotated']);
  expect([...f.items.values()][0]).toContain('rotated');
});

it('keeps credentials intact on refresh subject mismatch or a revoked grant', async () => {
  const f = fixture();
  const { grantId } = await f.attach();
  const original = [...f.items.values()][0];
  f.elapse(3700);
  f.identity.mockResolvedValueOnce(Response.json({ sub: 'different-account' }));
  f.refresh.mockResolvedValueOnce(
    Response.json({
      access_token: 'alien',
      refresh_token: 'alien-rotation',
      token_type: 'Bearer',
      expires_in: 3600,
    }),
  );
  await expect(f.client.check(owner, grantId, first, signal)).rejects.toMatchObject({
    kind: 'access',
  });
  f.refresh.mockResolvedValueOnce(error('invalid_grant', 400));
  await expect(f.client.check(owner, grantId, first, signal)).rejects.toMatchObject({
    kind: 'access',
  });
  expect([...f.items.values()][0]).toBe(original);
});

it('compensates only the creating operation and forgets the last local credential without revoking at Google', async () => {
  const f = fixture();
  const { grantId } = await f.attach();
  await f.attach(first, 'duplicate-operation');
  const marker = {
    ownerId: owner,
    remoteGrantId: grantId,
    resourceId: first,
    id: 'duplicate-operation',
  };
  await f.client.detach({ ...marker, kind: 'select' }, signal);
  await expect(f.client.check(owner, grantId, first, signal)).resolves.toBeDefined();
  const next = await f.client.connect(signal);
  await f.client.detach({ ...marker, kind: 'detach' }, signal);
  expect(f.items.size).toBe(0);
  await next.attach(second, signal, 'second-operation');
  await expect(f.client.check(owner, grantId, first, signal)).rejects.toMatchObject({
    kind: 'access',
  });
  await f.client.detach(
    { ...marker, resourceId: second, id: 'second-operation', kind: 'select' },
    signal,
  );
  expect(f.items.size).toBe(0);
  expect(f.revoke).not.toHaveBeenCalled();
});

it('retries transient revocations, replays a confirmed Google revoke after restart, and permits fresh consent', async () => {
  const f = fixture();
  const { grantId } = await f.attach();
  await f.attach(second, 'second');
  const outstanding = await f.client.connect(signal);
  f.revoke.mockResolvedValueOnce(error('temporarily_unavailable', 503));
  await expect(f.client.revoke(owner, grantId, signal)).rejects.toMatchObject({
    kind: 'unavailable',
  });
  expect([...f.items.values()][0]).toContain('offline-initial');
  f.revoke.mockResolvedValueOnce(error('invalid_token', 400));
  await f.client.revoke(owner, grantId, signal);
  const attempts = f.request.mock.calls.filter(
    ([url]) => url === 'https://oauth2.googleapis.com/revoke',
  );
  expect(attempts.map(([, i]) => new URLSearchParams(i.body as string).get('token'))).toEqual([
    'offline-initial',
    'offline-initial',
    'access-initial',
  ]);
  expect([...f.items.values()][0]).not.toMatch(/offline-initial|access-initial|12345678/);
  await createYouTubeClient(f.ports).revoke(owner, grantId, signal);
  expect(f.revoke).toHaveBeenCalledTimes(3);
  await expect(outstanding.attach(first, signal, 'replay')).rejects.toMatchObject({
    kind: 'cancelled',
  });
  for (const id of [first, second])
    await expect(f.client.check(owner, grantId, id, signal)).rejects.toMatchObject({
      kind: 'access',
    });
  await f.attach();
  await expect(f.client.check(owner, grantId, first, signal)).resolves.toBeDefined();
});

it('reports manual revocation when neither stored token can confirm project-wide revocation', async () => {
  const f = fixture();
  const { grantId } = await f.attach();
  f.revoke.mockImplementation(async () => error('invalid_token', 400));
  await expect(f.client.revoke(owner, grantId, signal)).rejects.toMatchObject({
    kind: 'revocation',
  });
  expect([...f.items.values()][0]).toContain('offline-initial');
  f.items.clear();
  await expect(f.client.revoke(owner, grantId, signal)).rejects.toMatchObject({
    kind: 'revocation',
  });
});

it('verifies current channel ownership at selection and keeps failed secure writes retryable', async () => {
  const f = fixture();
  const offer = await f.client.connect(signal);
  f.list.mockResolvedValueOnce(Response.json({ items: [channel(second)] }));
  await expect(offer.attach(first, signal, 'marker')).rejects.toMatchObject({ kind: 'access' });
  f.ports.storage.set.mockRejectedValueOnce(new Error('private local details'));
  await expect(offer.attach(first, signal, 'marker')).rejects.toMatchObject({ kind: 'storage' });
  expect(f.items.size).toBe(0);
  await expect(offer.attach(first, signal, 'retry')).resolves.toBeDefined();
  await f.client.detach(
    {
      ownerId: owner,
      remoteGrantId: offer.grantId,
      resourceId: first,
      id: 'retry',
      kind: 'select',
    },
    signal,
  );
  expect(f.items.size).toBe(0);
});

it('ignores a late browser return and an older offer after a second Google sign-in', async () => {
  const f = fixture();
  const control = new AbortController();
  f.browse.mockImplementationOnce(async () => {
    control.abort();
    return redirect + '?code=late&state=state';
  });
  await expect(f.client.connect(control.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  expect(f.request).not.toHaveBeenCalled();
  const firstOffer = await f.client.connect(signal);
  f.identity.mockResolvedValueOnce(Response.json({ sub: 'another-account' }));
  const secondOffer = await f.client.connect(signal);
  expect(secondOffer.grantId).not.toBe(firstOffer.grantId);
  firstOffer.cancel();
  await expect(firstOffer.attach(first, signal, 'stale')).rejects.toMatchObject({
    kind: 'cancelled',
  });
  await expect(secondOffer.attach(first, signal, 'chosen')).resolves.toMatchObject({
    grantId: secondOffer.grantId,
  });
});

it('retains the latest verified refresh when the last binding is removed during a new selection', async () => {
  const f = fixture();
  const { grantId } = await f.attach();
  const offer = await f.client.connect(signal);
  f.list.mockResolvedValueOnce(error('invalid_token', 401));
  f.refresh.mockResolvedValueOnce(
    Response.json({
      access_token: 'access-newest',
      refresh_token: 'offline-newest',
      token_type: 'Bearer',
      expires_in: 3600,
    }),
  );
  await f.client.check(owner, grantId, first, signal);
  await f.client.detach(
    { ownerId: owner, remoteGrantId: grantId, resourceId: first, id: 'remove', kind: 'detach' },
    signal,
  );
  await offer.attach(second, signal, 'new-selection');
  expect([...f.items.values()][0]).toContain('offline-newest');
  expect([...f.items.values()][0]).not.toContain('offline-initial');
});
