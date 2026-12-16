import { Buffer } from 'node:buffer';
import { createPrivateKey, sign } from 'node:crypto';

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

// Team API key JWTs. ES256 requires a fixed-width r || s signature.
// https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests
export function createClient(env = process.env, send = fetch) {
  function required(name) {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing ${name} for App Store Connect.`);
    return value;
  }
  const kid = required('APPLE_API_KEY_ID');
  const iss = required('APPLE_API_ISSUER_ID');
  const p8 = required('APPLE_API_KEY_P8_BASE64');
  let key;
  try {
    key = createPrivateKey(Buffer.from(p8, 'base64'));
  } catch {
    throw new Error('APPLE_API_KEY_P8_BASE64 must contain a base64-encoded .p8 private key.');
  }
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('App Store Connect requires a P-256 signing key.');
  }

  return async function request(method, path, body) {
    const url = new URL(path, 'https://api.appstoreconnect.apple.com');
    if (!path.startsWith('/v1/') || !url.pathname.startsWith('/v1/')) {
      throw new Error('Expected an App Store Connect /v1/ path.');
    }
    const iat = Math.floor(Date.now() / 1000);
    const header = encode({ alg: 'ES256', kid, typ: 'JWT' });
    const claims = encode({ iss, iat, exp: iat + 120, aud: 'appstoreconnect-v1' });
    const input = `${header}.${claims}`;
    const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
    const token = `${input}.${signature.toString('base64url')}`;
    const response = await send(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 204) return;
    if (response.ok) return response.json();

    // Only surface Apple's structured diagnostics. A failed write may have taken effect.
    const result = await response.json().catch(() => null);
    const errors = Array.isArray(result?.errors) ? result.errors : [];
    let detail = errors
      .map((e) => [e.code, e.detail || e.title].filter(Boolean).join(' '))
      .join(' / ');
    for (const secret of [token, kid, iss, p8]) detail = detail.replaceAll(secret, '[redacted]');
    const message = `App Store Connect ${method} ${url.pathname} (HTTP ${response.status})`;
    const error = new Error(detail ? `${message} ${detail.replace(/\s+/g, ' ')}` : message);
    error.status = response.status;
    throw error;
  };
}
