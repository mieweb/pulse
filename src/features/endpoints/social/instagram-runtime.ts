import { fetch as expoFetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { installationId } from '@/db/local-settings';

import {
  brokerBaseUrl,
  createInstagramClient,
  InstagramError,
  INSTAGRAM_CALLBACK,
  type BrokerSession,
} from './instagram';
import { createBrowserProof, openAuthBrowser } from './native-auth';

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
        proof: createBrowserProof,
        browse: (url, signal) =>
          openAuthBrowser(url, INSTAGRAM_CALLBACK, signal, () => new InstagramError('cancelled')),
        request: (url, init) => expoFetch(url, { ...init, body: init.body as string }),
      })
    : null;
