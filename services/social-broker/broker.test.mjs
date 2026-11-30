import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createSocialBroker } from './broker.mjs';

const baseUrl = 'https://host.example/pulse/social';
const newProof = () => {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    state: randomBytes(32).toString('base64url'),
  };
};
const location = (res) => new URL(res.headers.get('Location'));

test('existing host sign-in → PKCE → assigned resources → independent detach and verified revocation', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'pulse-social-broker-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = Date.now();
  let owner = 'owner-one';
  let active = true;
  const revoked = new Set();
  const connection = {
    token: 'fixture-private-meta-token',
    businessId: '42',
    configId: '51',
    permissions: ['instagram_basic', 'instagram_manage_messages'],
    resources: [
      { id: '123', displayName: '@one' },
      { id: '456', displayName: '@two' },
    ],
  };
  const config = {
    filename: join(directory, 'broker.sqlite'),
    key: randomBytes(32),
    baseUrl,
    now: () => now,
    browserSession: () => ({
      ownerId: owner,
      sessionId: 'host-' + owner,
      expiresAt: now + 86400000,
    }),
    sessionActive: (name, id) => active && id === 'host-' + name,
    meta: {
      loginUrl: (state) => 'https://www.facebook.com/dialog/oauth?state=' + state,
      exchange: (code) => {
        assert.equal(code, 'fixture-meta-code');
        return connection;
      },
      inspect: (token) => {
        assert.equal(token, connection.token);
        return connection;
      },
      accessEnded: (token) => revoked.has(token),
    },
  };
  let broker = createSocialBroker(config);
  t.after(() => broker.close());
  const get = (path) => broker.handle(new Request(baseUrl + path));
  const post = (path, body, token, handler = broker) =>
    handler.handle(
      new Request(baseUrl + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  async function login(installation = 'device-one') {
    const { verifier, challenge, state } = newProof();
    const callback = location(
      await get('/session/browser?' + new URLSearchParams({ challenge, state, installation })),
    );
    assert.equal(callback.href.split('?')[0], 'pulsecam://auth/instagram');
    assert.equal(callback.searchParams.get('state'), state);
    const result = callback.searchParams.get('result');
    assert.equal(
      (await post('/session/redeem', { result, verifier: newProof().verifier })).status,
      400,
    );
    const session = await (await post('/session/redeem', { result, verifier })).json();
    assert.equal(session.ownerId, owner);
    assert.equal((await post('/session/redeem', { result, verifier })).status, 400);
    return session.token;
  }
  const token = await login();
  async function start(session = token) {
    const p = newProof();
    const { ticket } = await (await post('/instagram/start', p, session)).json();
    return { ...p, ticket };
  }
  await t.test(
    'cleanup keeps fresh account choices usable until their selection window ends',
    async () => {
      async function offer(session, expectedStatus = 200) {
        const attempt = await start(session);
        const provider = location(await get('/instagram/browser?ticket=' + attempt.ticket));
        const query = new URLSearchParams({
          state: provider.searchParams.get('state'),
          code: 'fixture-meta-code',
        });
        const callback = location(await get('/instagram/callback?' + query));
        const response = await post(
          '/instagram/complete',
          {
            result: callback.searchParams.get('result'),
            verifier: attempt.verifier,
          },
          session,
        );
        assert.equal(response.status, expectedStatus);
        return (await response.json()).grantId;
      }
      const cleanupWorker = createSocialBroker(config);
      try {
        const grantId = await offer(token);
        const resource = { grantId, resourceId: '123' };
        const cleanup = (path, operationId, session = token) =>
          post(path, { ...resource, operationId }, session, cleanupWorker);
        const select = (operationId, session) =>
          post('/instagram/select', { ...resource, operationId }, session);

        // An attach timed out without a remote binding. Its cleanup runs after repeated consent.
        assert.equal(await offer(token), grantId);
        assert.equal((await cleanup('/instagram/cancel-attach', 'interrupted-attach')).status, 200);
        assert.equal((await select('retry', token)).status, 200);

        // Old grant, fresh offer: another installation chooses while the last attachment is removed.
        now += 300001;
        const otherDevice = await login('device-picking');
        assert.equal(await offer(otherDevice), grantId);
        assert.equal((await cleanup('/instagram/detach', 'remove-last')).status, 200);
        assert.equal((await post('/instagram/check', resource, token)).status, 403);
        now += 299999;
        assert.equal((await select('save-before-expiry', otherDevice)).status, 200);
        assert.equal((await cleanup('/instagram/detach', 'remove-saved', otherDevice)).status, 200);
        // The same token under a different configuration cannot renew this grant.
        const originalConfig = connection.configId;
        connection.configId = 'different-config';
        try {
          await offer(otherDevice, 403);
        } finally {
          connection.configId = originalConfig;
        }
        now += 1;
        assert.equal((await select('after-expiry', otherDevice)).status, 403);
      } finally {
        cleanupWorker.close();
      }
    },
  );
  const attempt = await start();
  owner = 'other-owner';
  assert.equal((await get('/instagram/browser?ticket=' + attempt.ticket)).status, 401);
  owner = 'owner-one';
  const provider = location(await get('/instagram/browser?ticket=' + attempt.ticket));
  assert.equal((await get('/instagram/browser?ticket=' + attempt.ticket)).status, 400);
  // Real restart between provider redirect and completion. The short-lived transaction survives.
  broker.close();
  broker = createSocialBroker(config);
  const callback = location(
    await get(
      '/instagram/callback?' +
        new URLSearchParams({
          state: provider.searchParams.get('state'),
          code: 'fixture-meta-code',
        }),
    ),
  );
  assert.equal(callback.searchParams.get('state'), attempt.state);
  const exchange = { result: callback.searchParams.get('result'), verifier: attempt.verifier };
  const otherSession = await login();
  assert.equal((await post('/instagram/complete', exchange, otherSession)).status, 401);
  const result = await (await post('/instagram/complete', exchange, token)).json();
  assert.equal((await post('/instagram/complete', exchange, token)).status, 400);
  assert.deepEqual(result.resources, connection.resources);
  assert.equal('token' in result, false);
  assert.equal(
    (
      await post(
        '/instagram/attach',
        { grantId: result.grantId, resourceId: '999', operationId: 'invalid-account-check' },
        token,
      )
    ).status,
    403,
  );
  const grant = { grantId: result.grantId };
  const first = { ...grant, resourceId: '123', operationId: 'select-1' },
    second = { ...grant, resourceId: '456', operationId: 'select-2' };
  assert.equal((await post('/instagram/check', first, token)).status, 403);
  assert.equal((await post('/instagram/attach', first, token)).status, 200);
  assert.equal((await post('/instagram/attach', second, token)).status, 200);
  await t.test('cancelling a duplicate selection preserves the existing binding', async () => {
    const duplicate = { ...first, operationId: 'repeat-selection' };
    assert.equal((await post('/instagram/select', duplicate, token)).status, 200);
    assert.equal((await post('/instagram/cancel-attach', duplicate, token)).status, 200);
    assert.equal((await post('/instagram/select', duplicate, token)).status, 409);
    assert.equal((await post('/instagram/check', first, token)).status, 200);
  });
  await t.test('upgrading preserves bindings that predate operation tracking', async () => {
    broker.close();
    // Reopen the on-disk fixture with the original attachments schema and existing rows.
    const previous = new DatabaseSync(config.filename);
    previous.exec('DROP TABLE attachment_creators');
    previous.close();
    broker = createSocialBroker(config);
    const reconnect = { ...first, operationId: 'reconnect-after-upgrade' };
    assert.equal((await post('/instagram/select', reconnect, token)).status, 200);
    assert.equal((await post('/instagram/cancel-attach', reconnect, token)).status, 200);
    assert.equal((await post('/instagram/check', first, token)).status, 200);
  });
  const secondDevice = await login('device-two');
  assert.equal((await post('/instagram/check', first, secondDevice)).status, 403);
  assert.equal((await post('/instagram/attach', first, secondDevice)).status, 200);
  owner = 'owner-two';
  const foreignToken = await login();
  assert.equal((await post('/instagram/check', first, foreignToken)).status, 403);
  assert.equal((await post('/instagram/detach', first, foreignToken)).status, 200);
  assert.equal((await post('/instagram/check', first, token)).status, 200);
  assert.equal((await post('/instagram/detach', first, token)).status, 200);
  assert.equal((await post('/instagram/detach', first, token)).status, 200);
  assert.equal((await post('/instagram/check', first, token)).status, 403);
  assert.equal((await post('/instagram/check', second, token)).status, 200);
  assert.equal((await post('/instagram/check', first, secondDevice)).status, 200);
  // Two broker handles share the SQLite file. Cancel before a delayed attach reaches
  // its commit, and retry that cancelled attach even after a newer selection succeeds.
  const inspected = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const worker = createSocialBroker({
    ...config,
    meta: {
      ...config.meta,
      inspect: async () => {
        inspected.resolve();
        await resume.promise;
        return connection;
      },
    },
  });
  t.after(() => worker.close());
  const interrupted = { ...first, operationId: 'interrupted-select' };
  const outstanding = worker.handle(
    new Request(baseUrl + '/instagram/select', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(interrupted),
    }),
  );
  await inspected.promise;
  assert.equal((await post('/instagram/cancel-attach', interrupted, token)).status, 200);
  resume.resolve();
  assert.equal((await outstanding).status, 409);
  assert.equal((await post('/instagram/select', interrupted, token)).status, 409);
  assert.equal((await post('/instagram/check', first, token)).status, 403);
  const repair = { ...first, operationId: 'new-selection' };
  assert.equal((await post('/instagram/select', repair, token)).status, 200);
  assert.equal((await post('/instagram/cancel-attach', interrupted, token)).status, 200);
  assert.equal((await post('/instagram/check', first, token)).status, 200);
  await t.test('cancelling a repair removes only the attachment it created', async () => {
    assert.equal((await post('/instagram/cancel-attach', repair, token)).status, 200);
    assert.equal((await post('/instagram/check', first, token)).status, 403);
    assert.equal((await post('/instagram/check', second, token)).status, 200);
    assert.equal((await post('/instagram/check', first, secondDevice)).status, 200);
  });

  assert.equal(
    (await (await post('/instagram/revoke', grant, token)).json()).error,
    'manual-revocation',
  );
  assert.equal((await post('/instagram/check', second, token)).status, 200);
  revoked.add(connection.token);
  assert.equal((await post('/instagram/revoke', grant, token)).status, 200);
  assert.equal((await post('/instagram/revoke', grant, secondDevice)).status, 200);
  assert.equal((await post('/instagram/revoke', grant, foreignToken)).status, 403);
  assert.equal((await post('/instagram/check', second, token)).status, 403);
  const pending = await start();
  now += 300001;
  assert.equal((await get('/instagram/browser?ticket=' + pending.ticket)).status, 400);
  active = false;
  assert.equal((await post('/instagram/start', newProof(), token)).status, 401);
  const ddl = readFileSync(config.filename);
  for (const secret of [
    token,
    foreignToken,
    connection.token,
    'fixture-meta-code',
    exchange.result,
  ])
    assert.equal(
      ddl.includes(Buffer.from(secret)),
      false,
      'credentials must not appear in the database file',
    );
});
