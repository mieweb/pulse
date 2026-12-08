import { expect, it, jest } from '@jest/globals';
import type { File } from 'expo-file-system';

import { uploadPublishChunk } from './publish-chunk';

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
