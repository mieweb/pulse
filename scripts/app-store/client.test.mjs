import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import { createClient } from './client.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = {
  APPLE_API_KEY_ID: 'test-key-id',
  APPLE_API_ISSUER_ID: 'test-issuer-id',
  APPLE_API_KEY_P8_BASE64: Buffer.from(
    privateKey.export({ format: 'pem', type: 'pkcs8' }),
  ).toString('base64'),
};

test('signs a short-lived team JWT and preserves queries and pagination links', async () => {
  const page = { data: [], links: { next: 'next-page' } };
  const path = '/v1/builds?filter%5Bapp%5D=123';
  const request = createClient(env, async (url, options) => {
    assert.equal(url.href, 'https://api.appstoreconnect.apple.com' + path);
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    const [scheme, jwt] = options.headers.Authorization.split(' ');
    assert.equal(scheme, 'Bearer');
    const [header, claims, signature] = jwt.split('.');
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());
    assert.deepEqual(decode(header), { alg: 'ES256', kid: env.APPLE_API_KEY_ID, typ: 'JWT' });
    const { iss, aud, iat, exp } = decode(claims);
    assert.equal(iss, env.APPLE_API_ISSUER_ID);
    assert.equal(aud, 'appstoreconnect-v1');
    assert.ok(Math.abs(iat - Date.now() / 1000) < 5);
    assert.equal(exp - iat, 120);
    assert.ok(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    );
    return Response.json(page);
  });
  assert.deepEqual(await request('GET', path), page);
});

test('writes the supplied document and accepts an empty 204', async () => {
  const body = { data: { type: 'builds', id: '84' } };
  const request = createClient(env, async (_, options) => {
    assert.equal(options.method, 'PATCH');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(options.body), body);
    return new Response(null, { status: 204 });
  });
  assert.equal(
    await request('PATCH', '/v1/appStoreVersions/123/relationships/build', body),
    undefined,
  );
});

test('rejects missing or invalid credentials and paths outside the API', async () => {
  assert.throws(() => createClient({}), /APPLE_API_KEY_ID/);
  assert.throws(() => createClient({ ...env, APPLE_API_KEY_P8_BASE64: 'bad' }), /base64-encoded/);
  const request = createClient(env, () => assert.fail('unexpected fetch'));
  for (const path of ['https://example.com/v1/apps', '//example.com/v1/apps', '/v1/../apps']) {
    await assert.rejects(request('GET', path), /Expected an App Store Connect/);
  }
});

test('reports Apple errors without credentials or replaying a failed write', async () => {
  let attempts = 0;
  const request = createClient(env, async (_, { headers }) => {
    attempts++;
    const detail = `Missing information\n${headers.Authorization} ${Object.values(env).join(' ')}`;
    return Response.json({ errors: [{ code: 'STATE_ERROR', detail }] }, { status: 409 });
  });
  await assert.rejects(request('POST', '/v1/reviewSubmissions', {}), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /HTTP 409.*STATE_ERROR Missing information/);
    assert.doesNotMatch(error.message, /Bearer ey|[\r\n]/);
    for (const value of Object.values(env)) assert.ok(!error.message.includes(value));
    return true;
  });
  assert.equal(attempts, 1);
});
