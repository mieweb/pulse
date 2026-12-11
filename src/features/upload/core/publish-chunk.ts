import type { UploadChunk } from './tus-client';

export const PUBLISH_CHUNK_BYTES = 2 * 1024 * 1024;

/** The standalone publish transport uses Expo's native redirect and raw-byte support. */
export const publishFetch: typeof fetch = (url, init) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only load native networking when publishing
  const { fetch } = require('expo/fetch') as typeof import('expo/fetch');
  return fetch(url, { ...init, credentials: 'omit', redirect: 'manual' });
};

/** React Native's AbortSignal polyfill exposes aborted but lacks throwIfAborted. */
export function checkPublishCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

export const publishTusFetch: typeof fetch = async (url, init) => {
  const signal = init?.signal;
  if (signal) checkPublishCancelled(signal);
  if (init?.method !== 'POST' || !signal) return publishFetch(url, init);

  // A dispatched create may already have reserved space. Let a late 201 supply the Location
  // for DELETE. Only start the grace period when the person cancels.
  const create = new AbortController();
  let grace: ReturnType<typeof setTimeout> | undefined;
  const onCancel = () => {
    grace = setTimeout(() => create.abort(), 15000);
  };
  signal.addEventListener('abort', onCancel, { once: true });
  try {
    return await publishFetch(url, { ...init, signal: create.signal });
  } finally {
    signal.removeEventListener('abort', onCancel);
    clearTimeout(grace);
  }
};

export const uploadPublishChunk: UploadChunk = async ({
  resourceUrl,
  file,
  offset,
  chunkBytes,
  headers,
  signal,
}) => {
  if (chunkBytes > PUBLISH_CHUNK_BYTES) throw new Error('Publish chunk exceeds its size limit.');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- discovery alone doesn't need the native filesystem
  const { FileMode } = require('expo-file-system') as typeof import('expo-file-system');
  const handle = file.open(FileMode.ReadOnly);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    handle.offset = offset;
    bytes = handle.readBytes(chunkBytes);
  } finally {
    handle.close();
  }
  if (bytes.length !== chunkBytes) throw new Error('The saved export changed during publishing.');
  const response = await publishFetch(resourceUrl, {
    method: 'PATCH',
    headers,
    body: bytes,
    signal,
  });
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  return { status: response.status, headers: responseHeaders, redirected: response.redirected };
};
