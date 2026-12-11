import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { getEventListeners } from 'node:events';
import type { File } from 'expo-file-system';

import { publishTusFetch, uploadPublishChunk } from './publish-chunk';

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
  const url = 'https://vault.test/upload';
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
    const pending = publishTusFetch(url, { method: 'POST', signal: session.signal });
    const dispatchedSignal = mockFetch.mock.calls[0][1]!.signal!;
    return { session, response, pending, dispatchedSignal };
  }

  it('allows a healthy create to take longer than the cancellation grace period', async () => {
    const { session, response, pending, dispatchedSignal } = startCreate();
    jest.advanceTimersByTime(30_000);
    expect(dispatchedSignal.aborted).toBe(false);
    response.resolve(created);
    await expect(pending).resolves.toBe(created);
    expect(getEventListeners(session.signal, 'abort')).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['201', 'timeout'])(
    'bounds a cancelled create and cleans up after %s',
    async (result) => {
      const { session, response, pending, dispatchedSignal } = startCreate();
      jest.advanceTimersByTime(30_000);
      session.abort();
      jest.advanceTimersByTime(14_999);
      expect(dispatchedSignal.aborted).toBe(false);
      if (result === '201') {
        response.resolve(created);
        await expect(pending).resolves.toBe(created);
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

  it('skips a create cancelled before dispatch and passes a live HEAD its session signal', async () => {
    const session = new AbortController();
    session.abort();
    await expect(
      publishTusFetch(url, { method: 'POST', signal: session.signal }),
    ).rejects.toThrow();
    expect(mockFetch).not.toHaveBeenCalled();
    const head = new AbortController();
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await publishTusFetch(url, { method: 'HEAD', signal: head.signal });
    expect(mockFetch.mock.calls[0][1]?.signal).toBe(head.signal);
    expect(jest.getTimerCount()).toBe(0);
  });
});
