import { Buffer } from 'buffer';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';

const base64url = (s: string) => s.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const nonce = async () =>
  base64url(Buffer.from(await Crypto.getRandomBytesAsync(32)).toString('base64'));

export async function createBrowserProof() {
  const verifier = await nonce();
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });
  return { verifier, challenge: base64url(digest), state: await nonce() };
}

export async function openAuthBrowser(
  url: string,
  redirectUri: string,
  signal: AbortSignal,
  cancelled: () => Error,
) {
  if (signal.aborted) throw cancelled();
  const cancel = () => {
    try {
      WebBrowser.dismissAuthSession();
    } catch {}
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const response = await WebBrowser.openAuthSessionAsync(url, redirectUri);
    if (response.type !== 'success' || signal.aborted) throw cancelled();
    return response.url;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
