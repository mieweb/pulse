import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { getEventListeners } from 'node:events';
import type { File } from 'expo-file-system';

import { publishFetch, uploadPublishChunk } from './publish-chunk';
import { uploadViaTus, type TusUploadOptions } from './tus-client';

jest.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'readOnly' } }));
jest.mock('expo/fetch', () => ({
  fetch: (...args: Parameters<typeof fetch>) => mockFetch(...args),
}));

const mockFetch = jest.fn<typeof fetch>();

it('sends the requested byte range as binary and refuses native redirects', async () => {
  const data = Uint8Array.of(0x99, 0x00, 0xfe, 0xba);
  const reader = {
    offset: 0,
    readBytes(length: number) {
      return data.slice(this.offset, this.offset + length);
    },
    close: jest.fn(),
  };
  const file = { open: () => reader } as unknown as File;
  mockFetch.mockResolvedValue(
    new Response(null, { status: 204, headers: { 'Upload-Offset': '3' } }),
  );
  const input = {
    resourceUrl: 'https://vault.test/upload/1',
    kind: 'video' as const,
    offset: 1,
    chunkBytes: 2,
    totalBytes: 4,
    headers: { Authorization: 'Bearer fixture' },
    file,
  };
  await expect(uploadPublishChunk(input)).resolves.toEqual({
    status: 204,
    headers: { 'upload-offset': '3' },
    redirected: false,
  });
  expect(mockFetch).toHaveBeenCalledWith(
    input.resourceUrl,
    expect.objectContaining({
      body: Uint8Array.of(0x00, 0xfe),
      method: 'PATCH',
      headers: input.headers,
      redirect: 'manual',
      credentials: 'omit',
    }),
  );
  await expect(uploadPublishChunk({ ...input, offset: 3 })).rejects.toThrow('saved export changed');
  expect(reader.close).toHaveBeenCalledTimes(2);
  expect(mockFetch).toHaveBeenCalledTimes(1);

  const redirected = new Response(null, { status: 204 });
  Object.defineProperty(redirected, 'redirected', { value: true });
  mockFetch.mockResolvedValueOnce(redirected);
  await expect(uploadPublishChunk(input)).resolves.toMatchObject({ redirected: true });
});

describe('TUS create cancellation', () => {
  const opts: TusUploadOptions = {
    server: 'https://vault.test',
    artifactId: 'one',
    token: null,
    filename: 'test.mp4',
    kind: 'video',
    file: { size: 8 } as File,
    fetchImpl: publishFetch,
    createCancelGraceMs: 15000,
    uploadChunk: uploadPublishChunk,
  };
  const resourceUrl = 'https://vault.test/upload/one';
  const created = new Response(null, { status: 201, headers: { Location: '/upload/one' } });
  beforeEach(() => {
    mockFetch.mockReset();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function startCreate() {
    const session = new AbortController();
    const response = Promise.withResolvers<Response>();
    mockFetch.mockImplementationOnce((_url, init) => {
      init?.signal?.addEventListener('abort', () => response.reject(new Error('Request aborted')));
      return response.promise;
    });
    const onResourceCreated = jest.fn();
    const pending = uploadViaTus({ ...opts, signal: session.signal, onResourceCreated });
    const dispatchedSignal = mockFetch.mock.calls[0][1]!.signal!;
    return { session, response, pending, dispatchedSignal, onResourceCreated };
  }

  it('allows a healthy create to take longer than the cancellation grace period', async () => {
    const { session, response, pending, dispatchedSignal } = startCreate();
    jest.advanceTimersByTime(30_000);
    expect(dispatchedSignal.aborted).toBe(false);
    mockFetch.mockResolvedValueOnce(new Response(null, { headers: { 'Upload-Offset': '8' } }));
    response.resolve(created);
    await expect(pending).resolves.toEqual({ resourceUrl });
    expect(getEventListeners(session.signal, 'abort')).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['201', 'timeout'])(
    'bounds a cancelled create and cleans up after %s',
    async (result) => {
      const { session, response, pending, dispatchedSignal, onResourceCreated } = startCreate();
      jest.advanceTimersByTime(30_000);
      session.abort();
      jest.advanceTimersByTime(14_999);
      expect(dispatchedSignal.aborted).toBe(false);
      if (result === '201') {
        response.resolve(created);
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(onResourceCreated).toHaveBeenCalledWith(resourceUrl);
      } else {
        const rejected = expect(pending).rejects.toThrow('Request aborted');
        jest.advanceTimersByTime(1);
        expect(dispatchedSignal.aborted).toBe(true);
        await rejected;
      }
      expect(getEventListeners(session.signal, 'abort')).toHaveLength(0);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it.each([false, true])(
    'bounds a stalled create error body (cancel before headers: %s)',
    async (cancelBeforeHeaders) => {
      const { session, response, pending, dispatchedSignal } = startCreate();
      const reading = Promise.withResolvers<void>();
      const res = new Response(null, { status: 503 });
      jest.spyOn(res, 'json').mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            reading.resolve();
            dispatchedSignal.addEventListener('abort', () => reject(new Error('Body aborted')));
          }),
      );
      if (cancelBeforeHeaders) session.abort();
      response.resolve(res);
      await reading.promise;
      if (!cancelBeforeHeaders) session.abort();
      const rejected = expect(pending).rejects.toMatchObject({ statusCode: 503 });
      jest.advanceTimersByTime(15000);
      expect(dispatchedSignal.aborted).toBe(true);
      await rejected;
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(getEventListeners(session.signal, 'abort')).toHaveLength(0);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('skips a create cancelled before dispatch and passes a live HEAD its session signal', async () => {
    const session = new AbortController();
    session.abort();
    await expect(uploadViaTus({ ...opts, signal: session.signal })).rejects.toThrow();
    expect(mockFetch).not.toHaveBeenCalled();
    const head = new AbortController();
    mockFetch.mockResolvedValueOnce(new Response(null, { headers: { 'Upload-Offset': '8' } }));
    await uploadViaTus({ ...opts, resumeUrl: resourceUrl, signal: head.signal });
    expect(mockFetch.mock.calls[0][1]?.method).toBe('HEAD');
    expect(mockFetch.mock.calls[0][1]?.signal).toBe(head.signal);
    expect(jest.getTimerCount()).toBe(0);
  });
});
