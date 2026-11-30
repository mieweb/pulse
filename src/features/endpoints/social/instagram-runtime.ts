import { Buffer } from 'buffer';
import * as Crypto from 'expo-crypto';
import { fetch as expoFetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import { installationId } from '@/db/local-settings';

import {
  brokerBaseUrl,
  createInstagramClient,
  InstagramError,
  INSTAGRAM_CALLBACK,
  type BrokerSession,
} from './instagram';

// Expo inlines this public URL at build time. A destination or incoming link cannot set it.
const baseUrl = brokerBaseUrl(process.env.EXPO_PUBLIC_PULSE_SOCIAL_BROKER_URL);
const key = 'pulse.social-broker.session.v1';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
async function getSession(): Promise<BrokerSession | null> {
  const raw = await SecureStore.getItemAsync(key, options);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (
      data.issuer === baseUrl &&
      data.installation === installationId() &&
      typeof data.token === 'string' &&
      data.token &&
      typeof data.ownerId === 'string' &&
      data.ownerId &&
      Number.isSafeInteger(data.expiresAt)
    ) {
      return { ownerId: data.ownerId, token: data.token, expiresAt: data.expiresAt };
    }
  } catch {}
  return null;
}

// Serialize sign-in with clearing an expired bearer so a late 401 cannot delete a newer session.
let writes: Promise<void> = Promise.resolve();
function changeSession(action: () => Promise<void>) {
  const wrote = writes.then(action);
  writes = wrote.catch(() => {});
  return wrote;
}

const base64url = (s: string) => s.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const nonce = async () =>
  base64url(Buffer.from(await Crypto.getRandomBytesAsync(32)).toString('base64'));

export const instagramClient =
  Platform.OS === 'ios' && baseUrl
    ? createInstagramClient({
        baseUrl,
        installationId,
        getSession,
        setSession: (session) =>
          changeSession(() =>
            SecureStore.setItemAsync(
              key,
              JSON.stringify({ ...session, issuer: baseUrl, installation: installationId() }),
              options,
            ),
          ),
        clearSession: (token) =>
          changeSession(async () => {
            if ((await getSession())?.token === token)
              await SecureStore.deleteItemAsync(key, options);
          }),
        async proof() {
          const verifier = await nonce();
          const digest = await Crypto.digestStringAsync(
            Crypto.CryptoDigestAlgorithm.SHA256,
            verifier,
            { encoding: Crypto.CryptoEncoding.BASE64 },
          );
          return { verifier, challenge: base64url(digest), state: await nonce() };
        },
        async browse(url, signal) {
          if (signal.aborted) throw new InstagramError('cancelled');
          const cancel = () => {
            try {
              WebBrowser.dismissAuthSession();
            } catch {}
          };
          signal.addEventListener('abort', cancel, { once: true });
          try {
            const response = await WebBrowser.openAuthSessionAsync(url, INSTAGRAM_CALLBACK);
            if (response.type !== 'success' || signal.aborted)
              throw new InstagramError('cancelled');
            return response.url;
          } finally {
            signal.removeEventListener('abort', cancel);
          }
        },
        request: (url, init) => expoFetch(url, { ...init, body: init.body as string }),
      })
    : null;
