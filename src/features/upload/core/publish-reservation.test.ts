import { afterEach, describe, expect, it, jest } from '@jest/globals';

import {
  discoverPublishServer,
  PUBLIC_VAULT_SERVER,
  requestPublishReservation,
} from './publish-reservation';

jest.mock('./publish-chunk', () => ({
  publishFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

const privateVault = 'https://huddle.example/per-org/vault';
const compatible = {
  minSupportedVersion: 2,
  maxSupportedVersion: 2,
  anonymousReservations: true,
  viewLinks: true,
};
const id = 'bb3b154f-3e3d-460d-8ada-f95baf460907';
const reservation = (server: string) => ({
  server,
  artifactId: id,
  token: 'opaque-upload-secret',
  expiresAt: Math.floor(Date.now() / 1000) + 60,
});
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });

describe('direct publish reservations', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([PUBLIC_VAULT_SERVER, privateVault, 'http://127.0.0.1:4545/vault'])(
    'discovers and reserves on the selected server %s with no existing link',
    async (server) => {
      const data = reservation(server);
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(json(200, compatible))
        .mockResolvedValueOnce(json(201, { ...data, upload: 'https://other.example/unused' }));
      await expect(requestPublishReservation(server + '/')).resolves.toEqual({
        server,
        artifactId: id,
        token: data.token,
        ref: null,
      });
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        server + '/capabilities',
        server + '/reservations',
      ]);
      for (const [, init] of fetch.mock.calls) {
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
        expect(init?.headers).not.toHaveProperty('Authorization');
      }
      expect(fetch.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', cache: 'no-store' });
    },
  );

  it.each([false, undefined, 'true', 1])(
    'retains the pairing flow for anonymousReservations=%p',
    async (flag) => {
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(json(200, { ...compatible, anonymousReservations: flag }));
      await expect(requestPublishReservation(privateVault)).rejects.toThrow(/upload link/);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      caps: { ...compatible, minSupportedVersion: 3, maxSupportedVersion: 3 },
      reason: /Update the app/,
    },
    { caps: { ...compatible, viewLinks: false }, reason: /playback link/ },
  ])('skips the reservation when discovery cannot support publishing', async ({ caps, reason }) => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, caps));
    await expect(requestPublishReservation(privateVault)).rejects.toThrow(reason);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reuses discovery from the current file preparation', async () => {
    const network = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(200, compatible))
      .mockResolvedValueOnce(json(201, reservation(privateVault)));
    const checked = await discoverPublishServer(privateVault);
    await requestPublishReservation(checked);
    expect(network.mock.calls.map(([url]) => url)).toEqual([
      privateVault + '/capabilities',
      privateVault + '/reservations',
    ]);
  });

  it.each([
    { server: 'https://other.example/vault' },
    { server: privateVault + '/other' },
    { server: privateVault + '?ignored=true' },
    { server: 'https://user@huddle.example/per-org/vault' },
    { artifactId: 'invalid' },
    { token: null },
    { token: 'bad\nheader' },
    { expiresAt: 0 },
    { expiresAt: '9999999999' },
  ])('refuses credentials with invalid reservation fields', async (overrides) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(200, compatible))
      .mockResolvedValueOnce(json(201, { ...reservation(privateVault), ...overrides }));
    await expect(requestPublishReservation(privateVault)).rejects.toThrow(
      /invalid upload reservation/,
    );
  });

  it.each([
    'http://vault.example.org',
    'https://app:secret@vault.example/',
    privateVault + '#token',
    privateVault + '?q',
  ])('refuses invalid selected server %s before discovery', async (server) => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    await expect(requestPublishReservation(server)).rejects.toThrow(/valid Vault address/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['60', 60000],
    ['nonsense', undefined],
  ])('reports quota with the server retry window', async (header, ms) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(200, compatible))
      .mockResolvedValueOnce(
        new Response('opaque-upload-secret', {
          status: 429,
          headers: { 'Retry-After': String(header) },
        }),
      );
    await expect(requestPublishReservation(privateVault)).rejects.toMatchObject({
      name: 'PublishReservationError',
      statusCode: 429,
      retryAfterMs: ms,
      message: expect.stringMatching(/limited new reservations.*Try again/),
    });
  });

  it('keeps an unavailable selection and does not try the public host', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('opaque-upload-secret'));
    await expect(requestPublishReservation(privateVault)).rejects.toThrow(/reach that server/);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([privateVault + '/capabilities']);
  });

  it('treats redirects and error bodies as failures without echoing their contents', async () => {
    for (const response of [
      new Response('opaque-upload-secret', {
        status: 307,
        headers: { location: 'https://other.example' },
      }),
      new Response('opaque-upload-secret', { status: 401 }),
      new Response('opaque-upload-secret', { status: 201 }),
      new Response('opaque-upload-secret', { status: 500 }),
    ]) {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(json(200, compatible))
        .mockResolvedValueOnce(response);
      await expect(requestPublishReservation(privateVault)).rejects.toMatchObject({
        name: 'PublishReservationError',
        message: expect.not.stringContaining('opaque-upload-secret'),
      });
    }
  });

  it('propagates cancellation during the POST', async () => {
    const controller = new AbortController();
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(200, compatible))
      .mockImplementationOnce(async (_url, init) => {
        controller.abort();
        expect(init?.signal?.aborted).toBe(true);
        throw new Error('aborted');
      });
    await expect(requestPublishReservation(privateVault, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
