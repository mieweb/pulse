import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Crypto from 'expo-crypto';
import { fetch as expoFetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { installationId } from '@/db/local-settings';
import { createBrowserProof, openAuthBrowser } from './native-auth';
import { createYouTubeClient, YouTubeError } from './youtube-google';
import { googleIOSConfig } from './youtube-ios-config';

const config = googleIOSConfig(process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID);
const schemes = Constants.expoConfig?.ios?.scheme;
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

function nativeClient(clientId: string) {
  return createYouTubeClient({
    clientId,
    installationId,
    storage: {
      get: (key) => SecureStore.getItemAsync(key, options),
      set: (key, value) => SecureStore.setItemAsync(key, value, options),
      remove: (key) => SecureStore.deleteItemAsync(key, options),
    },
    proof: createBrowserProof,
    digest: (input) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input),
    browse: (url, redirectUri, signal) =>
      openAuthBrowser(url, redirectUri, signal, () => new YouTubeError('cancelled')),
    request: (url, init) => expoFetch(url, { ...init, body: init.body as string }),
  });
}

export const youtubeClient =
  config &&
  Platform.OS === 'ios' &&
  Constants.executionEnvironment !== ExecutionEnvironment.StoreClient &&
  (Array.isArray(schemes) ? schemes.includes(config.scheme) : schemes === config.scheme)
    ? nativeClient(config.clientId)
    : null;

// Even a build without the old OAuth callback can forget credentials already on this device.
export function localYouTubeBindings(clientId: string) {
  if (Platform.OS !== 'ios') return null;
  const { authority, owner, detach } = nativeClient(clientId);
  return { authority, owner, detach };
}
