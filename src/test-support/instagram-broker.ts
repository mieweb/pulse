import { createHash, randomBytes } from 'node:crypto';

import { createSocialBroker } from '../../services/social-broker/broker.mjs';
import { createInstagramClient, type BrokerSession } from '@/features/endpoints/social/instagram';

/** Exercise the mobile protocol in process with the real SQLite broker and fixture identities. */
export function instagramBrokerFixture() {
  const baseUrl = 'https://account.example/services/pulse';
  const resources = [
    { id: '7001', displayName: '@team' },
    { id: '7002', displayName: '@studio' },
  ];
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
    baseUrl,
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
  let session: BrokerSession | null = null;
  let deny = false;
  const client = createInstagramClient({
    baseUrl,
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
        res = await broker.handle(new Request(baseUrl + '/instagram/callback?' + q));
      }
      return res.headers.get('location')!;
    },
  });
  return {
    client,
    close: () => broker.close(),
    denyConsent: () => {
      deny = true;
    },
  };
}
