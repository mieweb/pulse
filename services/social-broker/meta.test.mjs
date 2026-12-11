import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMetaProvider } from './meta.mjs';

test('Unified Login resolves portfolio and assigned Instagram identities and validates token audience', async () => {
  const calls = [];
  let scopes = ['instagram_basic', 'instagram_manage_messages'];
  let valid = true;
  let unavailable = false;
  let application = '93';
  let assets = [{ id: '1001', username: 'staff' }];
  const provider = createMetaProvider({
    appId: '93',
    configId: '61',
    appSecret: 'fixture-secret',
    callbackUrl: 'https://host.example/social/instagram/callback',
    fetchImpl: async (url, init) => {
      calls.push(url.pathname);
      assert.equal(url.origin, 'https://graph.facebook.com');
      assert.equal(init.redirect, 'error');
      switch (url.pathname) {
        case '/v27.0/oauth/access_token':
          assert.equal(url.searchParams.get('code'), 'fixture-code');
          return Response.json({ access_token: 'fixture-provider-token' });
        case '/v27.0/debug_token':
          if (unavailable) return Response.json({ error: { code: 4 } }, { status: 429 });
          return Response.json({ data: { is_valid: valid, app_id: application, scopes } });
        case '/v27.0/me':
          assert.equal(init.headers.Authorization, 'Bearer fixture-provider-token');
          assert.equal(url.searchParams.get('fields'), 'client_business_id');
          return Response.json({ id: '1000', client_business_id: '100' });
        case '/v27.0/me/assigned_instagram_accounts':
          assert.equal(url.searchParams.get('fields'), 'id,username');
          if (!assets.length) return Response.json({ data: [] });
          return url.searchParams.has('after')
            ? Response.json({ data: [{ id: '1002', username: 'volunteers' }] })
            : Response.json({
                data: assets,
                paging: { next: 'https://graph.facebook.com/foo', cursors: { after: 'cursor' } },
              });
        default:
          assert.fail('Unexpected Graph route');
      }
    },
  });
  const url = new URL(provider.loginUrl('opaque'));
  assert.equal(url.hostname, 'www.facebook.com');
  assert.equal(url.searchParams.get('config_id'), '61');
  assert.equal(url.searchParams.get('state'), 'opaque');
  assert.equal(url.searchParams.has('scope'), false);
  const result = await provider.exchange('fixture-code');
  assert.equal(result.businessId, '100');
  assert.deepEqual(result.resources, [
    { id: '1001', displayName: '@staff' },
    { id: '1002', displayName: '@volunteers' },
  ]);
  scopes = [];
  await assert.rejects(() => provider.inspect(result.token), /access/);
  scopes = ['instagram_basic'];
  assets = [];
  await assert.rejects(() => provider.inspect(result.token), /no-accounts/);
  application = '88';
  await assert.rejects(() => provider.inspect(result.token), /access/);
  valid = false;
  assert.equal(await provider.accessEnded(result.token), true);
  unavailable = true;
  await assert.rejects(() => provider.accessEnded(result.token), /unavailable/);
});
