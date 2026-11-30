// Server only. Nothing imports this module from either mobile shell.
import { createHmac } from 'node:crypto';

export class BrokerError extends Error {
  constructor(code, status) {
    super(code);
    this.status = status;
  }
}

const access = () => new BrokerError('access', 403);
const unavailable = () => new BrokerError('unavailable', 503);
const numericId = (value) => typeof value === 'string' && /^\d{1,32}$/.test(value);

/** Facebook Login for Business, Unified Login configuration, Graph v27. */
export function createMetaProvider({ appId, appSecret, configId, callbackUrl, fetchImpl = fetch }) {
  if (
    !numericId(appId) ||
    !numericId(configId) ||
    !appSecret ||
    new URL(callbackUrl).protocol !== 'https:'
  )
    throw new Error('Set Meta app ID, secret, configuration ID and an HTTPS callback URL.');
  async function graph(path, params, bearer) {
    const url = new URL('https://graph.facebook.com/v27.0/' + path);
    url.search = new URLSearchParams(params);
    if (bearer)
      url.searchParams.set(
        'appsecret_proof',
        createHmac('sha256', appSecret).update(bearer).digest('hex'),
      );
    const response = await fetchImpl(url, {
      headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    if (!response.ok || data.error) {
      // Rate limits and service errors are retryable, permission loss needs consent.
      if ([10, 102, 190, 200].includes(data.error?.code)) throw access();
      throw unavailable();
    }
    return data;
  }

  async function tokenInfo(token) {
    const { data } = await graph('debug_token', { input_token: token }, appId + '|' + appSecret);
    if (!data || typeof data.is_valid !== 'boolean') throw unavailable();
    if (data.is_valid && data.app_id !== appId) throw access();
    return data;
  }

  async function inspect(token) {
    const info = await tokenInfo(token);
    if (!info.is_valid || !Array.isArray(info.scopes) || !info.scopes.includes('instagram_basic'))
      throw access();
    const business = await graph('me', { fields: 'client_business_id' }, token);
    if (!numericId(business.client_business_id)) throw access();
    const accounts = new Map();
    const cursors = new Set();
    let after;
    do {
      const page = await graph(
        'me/assigned_instagram_accounts',
        { fields: 'id,username', ...(after ? { after } : {}) },
        token,
      );
      if (!Array.isArray(page.data)) throw unavailable();
      for (const account of page.data) {
        if (!numericId(account.id) || typeof account.username !== 'string' || !account.username)
          throw unavailable();
        accounts.set(account.id, { id: account.id, displayName: '@' + account.username });
      }
      // Rebuild the Graph URL. A next-page URL can contain access_token.
      after = page.paging?.next ? page.paging?.cursors?.after : null;
      if (page.paging?.next && (typeof after !== 'string' || !after || cursors.has(after)))
        throw unavailable();
      if (after) cursors.add(after);
    } while (after);
    if (!accounts.size) throw new BrokerError('no-accounts', 422);
    return {
      businessId: business.client_business_id,
      configId,
      permissions: info.scopes,
      resources: [...accounts.values()],
    };
  }
  return {
    loginUrl(state) {
      const url = new URL('https://www.facebook.com/dialog/oauth');
      url.search = new URLSearchParams({
        client_id: appId,
        config_id: configId,
        response_type: 'code',
        redirect_uri: callbackUrl,
        state,
      });
      return url.href;
    },
    async exchange(code) {
      const data = await graph('oauth/access_token', {
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: callbackUrl,
        code,
      });
      if (typeof data.access_token !== 'string' || !data.access_token) throw access();
      return { token: data.access_token, ...(await inspect(data.access_token)) };
    },
    inspect,
    async accessEnded(token) {
      // Meta's documented grant removal for this token family is in Business Settings.
      // A network or app-token failure must never be interpreted as successful revocation.
      return (await tokenInfo(token)).is_valid === false;
    },
  };
}
