import { describe, expect, it, jest } from '@jest/globals';

import {
  cancelTusUpload,
  readRetryAfterMs,
  TusUploadError,
  type UploadChunk,
  uploadViaTus,
} from './tus-client';
import { setClientIdentity } from './client-identity';

const SERVER = 'https://vault.example.test/pulsevault';
const ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Minimal stand-in for an expo-file-system `File` — only `.size` is read by tus-client (the actual bytes never flow through this module; see `uploadChunk`). */
function fakeFile(size: number) {
  return { size };
}

type FetchCall = { url: string; init?: RequestInit };

/** Hand-rolled fetch stub: records calls, returns the next programmed response for each method. Only used for the headers-only requests (create/HEAD/DELETE) — the byte-carrying PATCHes go through `uploadChunk` instead. */
function createFetchStub(responses: Partial<Record<string, Response[]>>) {
  const calls: FetchCall[] = [];
  const queues = new Map(Object.entries(responses).map(([k, v]) => [k, [...(v ?? [])]]));
  const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const method = init?.method ?? 'GET';
    const queue = queues.get(method);
    const next = queue?.shift();
    if (!next) throw new Error(`No stubbed response for ${method} ${url}`);
    return next;
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

type ChunkCall = {
  offset: number;
  chunkBytes: number;
  totalBytes: number;
  headers: Record<string, string>;
};

/** Hand-rolled stand-in for the native per-chunk upload task: records calls, returns the next programmed result. Each programmed result may carry `ticks` — in-flight byte counts to report through `onProgress` before resolving — and `redirected`, as the native task reports a redirect it followed. */
function createChunkStub(
  results: {
    status: number;
    headers?: Record<string, string>;
    ticks?: number[];
    redirected?: boolean;
  }[],
) {
  const calls: ChunkCall[] = [];
  const queue = [...results];
  const uploadChunk: UploadChunk = async ({
    offset,
    chunkBytes,
    totalBytes,
    headers,
    onProgress,
  }) => {
    calls.push({ offset, chunkBytes, totalBytes, headers });
    const next = queue.shift();
    if (!next) throw new Error('No stubbed chunk result');
    for (const tick of next.ticks ?? []) onProgress?.(tick);
    const result = { status: next.status, headers: next.headers ?? {} };
    return next.redirected === undefined ? result : { ...result, redirected: next.redirected };
  };
  return { uploadChunk, calls };
}

/** The 204 a TUS server returns for a successful PATCH: the new authoritative offset. */
function chunkOk(newOffset: number) {
  return { status: 204, headers: { 'Upload-Offset': String(newOffset) } };
}

const JSON_HEADERS: Record<string, string> = { 'content-type': 'application/json' };

/**
 * A redirect descriptor for `createRedirectFollowingFetchStub`: models a real
 * HTTP 3xx response instead of a plain 200/204/4xx Response.
 */
type RedirectDescriptor = { to: string; status?: number };

/**
 * Unlike `createFetchStub`, this models what an actual `fetch` implementation
 * does with a 3xx response: with the default `redirect: 'follow'` mode, the
 * runtime transparently resends the same method/headers (including
 * `Authorization`) to the `Location` target and only ever hands the caller the
 * final response — the 3xx itself, and the fact a redirect happened at all,
 * is invisible to application code unless the request explicitly opted out
 * via `redirect: 'manual'`. `leaked` records every request the *redirect
 * target* actually received, so a test can assert whether secrets reached an
 * attacker-controlled origin even though tus-client itself never saw an error.
 */
function createRedirectFollowingFetchStub(
  responses: Partial<Record<string, (Response | RedirectDescriptor)[]>>,
  finalResponse: () => Response,
) {
  const calls: FetchCall[] = [];
  const leaked: { url: string; headers: Record<string, string> }[] = [];
  const queues = new Map(Object.entries(responses).map(([k, v]) => [k, [...(v ?? [])]]));
  const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const method = init?.method ?? 'GET';
    const queue = queues.get(method);
    const next = queue?.shift();
    if (!next) throw new Error(`No stubbed response for ${method} ${url}`);
    if (next instanceof Response) return next;

    if (init?.redirect === 'manual') {
      return new Response(null, { status: next.status ?? 307, headers: { location: next.to } });
    }
    // Simulate the runtime transparently following the redirect: the target
    // receives the original request (with its Authorization header) before
    // tus-client ever gets a response back.
    leaked.push({
      url: next.to,
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
    });
    return finalResponse();
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, leaked };
}

describe('uploadViaTus', () => {
  it('reports a Vault quota and its retry window without repeated creates', async () => {
    const response = new Response('private body', {
      status: 429,
      headers: { 'Retry-After': '3600' },
    });
    const { fetchImpl, calls } = createFetchStub({ POST: [response] });
    await expect(
      uploadViaTus({
        server: SERVER,
        token: 'tok',
        artifactId: ARTIFACT_ID,
        filename: 'pulse.mp4',
        kind: 'video',
        file: fakeFile(10) as never,
        fetchImpl,
        uploadChunk: createChunkStub([]).uploadChunk,
      }),
    ).rejects.toMatchObject({
      statusCode: 429,
      retryAfterMs: 3_600_000,
      message: 'This Vault has reached its upload limit.',
    });
    expect(calls).toHaveLength(1);
  });

  it('understands a Retry-After HTTP date and ignores an unusable delay', () => {
    const now = Date.UTC(2026, 11, 8, 0, 0, 0);
    expect(readRetryAfterMs('Tue, 08 Dec 2026 00:00:05 GMT', now)).toBe(5000);
    expect(readRetryAfterMs('Mon, 07 Dec 2026 00:00:00 GMT', now)).toBe(0);
    expect(readRetryAfterMs('-1', now)).toBeUndefined();
    expect(readRetryAfterMs('99999999999999999999999', now)).toBeUndefined();
  });
  it('creates, HEADs once, then uploads a small file as a single chunk', async () => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([chunkOk(20)]);

    const progress: number[] = [];
    const result = await uploadViaTus({
      server: SERVER,
      token: 'tok',
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk,
      onProgress: ({ bytesSent }) => progress.push(bytesSent),
    });

    expect(result.resourceUrl).toBe('https://vault.example.test/pulsevault/upload/abc');
    expect(progress).toEqual([0, 20]);
    // Exactly one HEAD: completion is known from the last 204's Upload-Offset.
    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(1);

    const createCall = calls.find((c) => c.init?.method === 'POST');
    const headers = createCall?.init?.headers as Record<string, string>;
    expect(headers['Tus-Resumable']).toBe('1.0.0');
    expect(headers['Upload-Length']).toBe('20');
    expect(headers.Authorization).toBe('Bearer tok');
    expect(headers['Upload-Metadata']).toContain(`artifactId ${btoa(ARTIFACT_ID)}`);
    expect(headers['Upload-Metadata']).toContain(`kind ${btoa('video')}`);
    expect(headers['Upload-Metadata']).not.toContain('pulseFormat ');

    expect(chunkCalls).toHaveLength(1);
    expect(chunkCalls[0].offset).toBe(0);
    expect(chunkCalls[0].chunkBytes).toBe(20);
    expect(chunkCalls[0].totalBytes).toBe(20);
    expect(chunkCalls[0].headers['Upload-Offset']).toBe('0');
    expect(chunkCalls[0].headers.Authorization).toBe('Bearer tok');
  });

  it('splits a file into sequential bounded chunks, advancing on each 204 Upload-Offset', async () => {
    const file = fakeFile(25);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([
      chunkOk(10),
      chunkOk(20),
      chunkOk(25),
    ]);

    const progress: number[] = [];
    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      chunkSizeBytes: 10,
      fetchImpl,
      uploadChunk,
      onProgress: ({ bytesSent }) => progress.push(bytesSent),
    });

    // Strictly sequential, bounded, offset-labelled per chunk.
    expect(chunkCalls.map((c) => [c.offset, c.chunkBytes])).toEqual([
      [0, 10],
      [10, 10],
      [20, 5],
    ]);
    expect(chunkCalls.map((c) => c.headers['Upload-Offset'])).toEqual(['0', '10', '20']);
    // No in-flight ticks programmed — progress here is the durable offsets only.
    expect(progress).toEqual([0, 10, 20, 25]);
    // Still exactly one HEAD — no per-chunk offset polling on the happy path.
    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(1);
  });

  it('defaults to a single PATCH carrying the whole remainder (offset → EOF)', async () => {
    // Standard TUS shape (tus-js-client defaults chunkSize to Infinity): a
    // fresh 100 MB upload is ONE PATCH — one native background transfer, no
    // per-chunk staging or dead time. Bounding requires opting in.
    const size = 100 * 1024 * 1024;
    const file = fakeFile(size);
    const { fetchImpl } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([chunkOk(size)]);

    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk,
    });

    expect(chunkCalls.map((c) => [c.offset, c.chunkBytes])).toEqual([[0, size]]);
  });

  it('forwards in-flight progress ticks, then re-anchors on the server-acknowledged offset', async () => {
    const file = fakeFile(100);
    const { fetchImpl } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    // Native ticks are relative to the PATCH body; the last tick may claim
    // more than the wire has durably committed — the 204's offset re-anchors.
    const { uploadChunk } = createChunkStub([{ ...chunkOk(100), ticks: [30, 70, 100] }]);

    const progress: number[] = [];
    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk,
      onProgress: ({ bytesSent }) => progress.push(bytesSent),
    });

    expect(progress).toEqual([0, 30, 70, 100, 100]);
  });

  it('reports resumed in-flight progress as offset + bytes sent this attempt, clamped to the total', async () => {
    const file = fakeFile(100);
    const { fetchImpl } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '40' } })],
    });
    // 70 sent on a 60-byte remainder would claim 110/100 — must clamp.
    const { uploadChunk } = createChunkStub([{ ...chunkOk(100), ticks: [20, 70] }]);

    const progress: number[] = [];
    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk,
      onProgress: ({ bytesSent }) => progress.push(bytesSent),
    });

    expect(progress).toEqual([40, 60, 100, 100]);
  });

  it.each([0, -1, 0.5, NaN, Infinity])(
    'rejects an invalid chunkSizeBytes (%p) up front with a non-retryable error',
    async (chunkSizeBytes) => {
      const file = fakeFile(20);
      const { fetchImpl, calls } = createFetchStub({});
      const { uploadChunk, calls: chunkCalls } = createChunkStub([]);

      await expect(
        uploadViaTus({
          server: SERVER,
          token: null,
          artifactId: ARTIFACT_ID,
          filename: 'clip.mp4',
          kind: 'video',
          file: file as never,
          chunkSizeBytes,
          fetchImpl,
          uploadChunk,
        }),
      ).rejects.toMatchObject({ name: 'TusUploadError', retryable: false });
      // Fails fast: nothing was created and no bytes moved.
      expect(calls).toHaveLength(0);
      expect(chunkCalls).toHaveLength(0);
    },
  );

  it('treats a 204 without a usable Upload-Offset as transient: re-HEADs, then continues from the authoritative offset', async () => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [
        new Response(null, { status: 200, headers: { 'upload-offset': '0' } }),
        // The re-HEAD: the anomalous 204's chunk actually landed server-side.
        new Response(null, { status: 200, headers: { 'upload-offset': '10' } }),
      ],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([
      { status: 204 }, // no Upload-Offset header — position can't be trusted
      chunkOk(20),
    ]);

    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      chunkSizeBytes: 10,
      fetchImpl,
      uploadChunk,
    });

    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(2);
    // Second attempt resumed from the re-HEAD's offset, not a local guess.
    expect(chunkCalls.map((c) => [c.offset, c.chunkBytes])).toEqual([
      [0, 10],
      [10, 10],
    ]);
  });

  it('treats a 404 on the upload it just created as terminal, without creating another', async () => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 404 })],
    });
    const { uploadChunk } = createChunkStub([]);

    await expect(
      uploadViaTus({
        server: SERVER,
        token: 'tok',
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }),
    ).rejects.toMatchObject({ retryable: false, statusCode: 404 });
    expect(calls.filter((c) => c.init?.method === 'POST')).toHaveLength(1);
  });

  it('retries a transient (5xx) chunk failure by re-HEADing and re-attempting from the fresh offset', async () => {
    const file = fakeFile(30);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [
        new Response(null, { status: 200, headers: { 'upload-offset': '0' } }),
        // Re-HEAD after the failed second chunk: the server kept a partial 17
        // of it — the next chunk must start exactly there, not at a local
        // chunk-boundary guess.
        new Response(null, { status: 200, headers: { 'upload-offset': '17' } }),
      ],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([
      chunkOk(10),
      { status: 503, headers: JSON_HEADERS },
      chunkOk(27),
      chunkOk(30),
    ]);

    const result = await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      chunkSizeBytes: 10,
      fetchImpl,
      uploadChunk,
    });
    expect(result.resourceUrl).toBe('https://vault.example.test/pulsevault/upload/abc');
    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(2);
    expect(chunkCalls.map((c) => [c.offset, c.chunkBytes])).toEqual([
      [0, 10],
      [10, 10],
      [17, 10],
      [27, 3],
    ]);
  });

  it('retries a PATCH 409 (offset conflict) by re-HEADing and continuing from the server offset', async () => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [
        new Response(null, { status: 200, headers: { 'upload-offset': '0' } }),
        // The "failed" PATCH had actually landed its first 12 bytes.
        new Response(null, { status: 200, headers: { 'upload-offset': '12' } }),
      ],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([{ status: 409 }, chunkOk(20)]);

    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk,
    });

    expect(calls.filter((c) => c.init?.method === 'POST')).toHaveLength(1);
    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(2);
    expect(chunkCalls.map((c) => [c.offset, c.chunkBytes])).toEqual([
      [0, 20],
      [12, 8],
    ]);
  });

  it('logs the create, each retry with its reason, and where a resume picks up', async () => {
    const file = fakeFile(20);
    const { fetchImpl } = createFetchStub({
      POST: [
        new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc123def' } }),
      ],
      HEAD: [
        new Response(null, { status: 200, headers: { 'upload-offset': '0' } }),
        new Response(null, { status: 200, headers: { 'upload-offset': '12' } }),
      ],
    });
    const chunks = createChunkStub([{ status: 409 }, chunkOk(20)]);
    const kinds: string[] = [];
    const lines: string[] = [];
    const log = {
      info: (message: string) => lines.push(`info ${message}`),
      warn: (message: string) => lines.push(`warn ${message}`),
    };

    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk: (params) => {
        kinds.push(params.kind);
        return chunks.uploadChunk(params);
      },
      log,
    });

    expect(kinds).toEqual(['video', 'video']);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('info video: created upload for aaaaaaaa (20 B)');
    expect(lines[1]).toMatch(
      /^warn video: attempt 1 of 5 failed: Upload failed \(409\); retrying in 0\.\d s$/,
    );
    expect(lines[2]).toBe('info video: resuming, the server has 12 B of 20 B');
  });

  it('resumes an upload it already has from the HEAD offset, without creating one', async () => {
    const file = fakeFile(100);
    const resumeUrl = `${SERVER}/upload/abc`;
    const { fetchImpl, calls } = createFetchStub({
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '60' } })],
    });
    const { uploadChunk, calls: chunks } = createChunkStub([chunkOk(100)]);

    const result = await uploadViaTus({
      server: SERVER,
      token: 'fresh-token',
      artifactId: ARTIFACT_ID,
      filename: 'video.mp4',
      kind: 'video',
      file: file as never,
      resumeUrl,
      fetchImpl,
      uploadChunk,
    });

    expect(result.resourceUrl).toBe(resumeUrl);
    expect(calls.map((c) => c.init?.method)).toEqual(['HEAD']);
    expect(chunks).toEqual([expect.objectContaining({ offset: 60, chunkBytes: 40 })]);
    expect(chunks[0].headers.Authorization).toBe('Bearer fresh-token');
  });

  it('never resumes a kept upload on another origin: it creates the upload on this server', async () => {
    const file = fakeFile(10);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/new' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    const { uploadChunk, calls: chunks } = createChunkStub([chunkOk(10)]);
    const created: string[] = [];

    const result = await uploadViaTus({
      server: SERVER,
      token: 'current-token',
      artifactId: ARTIFACT_ID,
      filename: 'video.mp4',
      kind: 'video',
      file: file as never,
      resumeUrl: 'https://old-vault.example.test/pulsevault/upload/abc',
      fetchImpl,
      uploadChunk,
      onResourceCreated: (url) => created.push(url),
    });

    const fresh = `${new URL(SERVER).origin}/pulsevault/upload/new`;
    expect(result.resourceUrl).toBe(fresh);
    expect(created).toEqual([fresh]);
    expect(calls.map((c) => [c.init?.method, new URL(c.url).origin])).toEqual([
      ['POST', new URL(SERVER).origin],
      ['HEAD', new URL(SERVER).origin],
    ]);
    expect(chunks).toHaveLength(1);
  });

  it('fails a resume terminally with 404 when the server no longer has the upload', async () => {
    const { fetchImpl, calls } = createFetchStub({ HEAD: [new Response(null, { status: 404 })] });
    const { uploadChunk } = createChunkStub([]);
    const failure = await uploadViaTus({
      server: SERVER,
      token: 't',
      artifactId: ARTIFACT_ID,
      filename: 'video.mp4',
      kind: 'video',
      file: fakeFile(10) as never,
      resumeUrl: `${SERVER}/upload/gone`,
      fetchImpl,
      uploadChunk,
    }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TusUploadError);
    expect((failure as TusUploadError).statusCode).toBe(404);
    expect((failure as TusUploadError).retryable).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('treats a create 409 as terminal', async () => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(JSON.stringify({ error: 'Already exists' }), { status: 409 })],
    });
    const { uploadChunk } = createChunkStub([]);

    await expect(
      uploadViaTus({
        server: SERVER,
        token: null,
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }),
    ).rejects.toMatchObject({ retryable: false, statusCode: 409 });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a number', 'abc'],
    ['negative', '-1'],
    ['fractional', '1.5'],
    ['exponent', '1e1'],
    ['past the end of the file', '21'],
    ['beyond a safe integer', '9007199254740993'],
  ])('fails closed on a HEAD Upload-Offset that is %s, sending nothing', async (_, offset) => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [
        new Response(null, {
          status: 200,
          headers: offset === undefined ? {} : { 'upload-offset': offset },
        }),
      ],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([]);

    await expect(
      uploadViaTus({
        server: SERVER,
        token: null,
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }),
    ).rejects.toMatchObject({ name: 'TusUploadError', retryable: false });
    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(1);
    expect(chunkCalls).toHaveLength(0);
  });

  it('never advances past the end of the file on a PATCH offset: re-HEADs, which fails closed', async () => {
    const file = fakeFile(20);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [
        new Response(null, { status: 200, headers: { 'upload-offset': '0' } }),
        new Response(null, { status: 200, headers: { 'upload-offset': '30' } }),
      ],
    });
    const { uploadChunk, calls: chunkCalls } = createChunkStub([chunkOk(30)]);

    await expect(
      uploadViaTus({
        server: SERVER,
        token: null,
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }),
    ).rejects.toMatchObject({ retryable: false });
    expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(2);
    expect(chunkCalls).toHaveLength(1);
  });

  it('does not retry a terminal (4xx) failure', async () => {
    const file = fakeFile(5);
    const { fetchImpl } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    const { uploadChunk } = createChunkStub([{ status: 422 }]);

    await expect(
      uploadViaTus({
        server: SERVER,
        token: null,
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }),
    ).rejects.toMatchObject({ retryable: false, statusCode: 422 });
  });

  it('includes relatedTo and checksum in Upload-Metadata when provided', async () => {
    const file = fakeFile(1);
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '1' } })],
    });
    const { uploadChunk } = createChunkStub([]);

    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.vtt',
      kind: 'captions',
      relatedTo: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      checksum: 'sha256:deadbeef',
      file: file as never,
      fetchImpl,
      uploadChunk,
    });

    const createCall = calls.find((c) => c.init?.method === 'POST');
    const metadata = (createCall?.init?.headers as Record<string, string>)['Upload-Metadata'];
    expect(metadata).toContain(`relatedTo ${btoa('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')}`);
    expect(metadata).toContain(`checksum ${btoa('sha256:deadbeef')}`);
  });

  it('marks a packaged video as mp4-v1 on its TUS creation request', async () => {
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
    });
    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'published.mp4',
      kind: 'video',
      pulseFormat: 'mp4-v1',
      file: fakeFile(0) as never,
      fetchImpl,
      uploadChunk: createChunkStub([]).uploadChunk,
    });
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers['Upload-Metadata'].split(',')).toContain(`pulseFormat ${btoa('mp4-v1')}`);
  });

  it('includes an ASCII name in Upload-Metadata, and omits it when unset', async () => {
    const run = async (name?: string) => {
      const { fetchImpl, calls } = createFetchStub({
        POST: [
          new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } }),
        ],
        HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '1' } })],
      });
      const { uploadChunk } = createChunkStub([]);
      await uploadViaTus({
        server: SERVER,
        token: null,
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        name,
        file: fakeFile(1) as never,
        fetchImpl,
        uploadChunk,
      });
      const createCall = calls.find((c) => c.init?.method === 'POST');
      return (createCall?.init?.headers as Record<string, string>)['Upload-Metadata'];
    };

    expect(await run('Morning rounds')).toContain(`name ${btoa('Morning rounds')}`);
    // Unset: no `name` key at all (so an un-renamed draft sends nothing). Check
    // comma-parts precisely — a plain `.toContain('name ')` would false-match
    // the `filename ` part.
    const hasNameKey = (md: string) => md.split(',').some((p) => p.trim().startsWith('name '));
    expect(hasNameKey(await run(undefined))).toBe(false);
  });

  it('encodes a non-ASCII name as UTF-8 base64 (btoa alone would corrupt it)', async () => {
    const title = 'Café ☕ 🎥';
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '1' } })],
    });
    const { uploadChunk } = createChunkStub([]);
    await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      name: title,
      file: fakeFile(1) as never,
      fetchImpl,
      uploadChunk,
    });
    const createCall = calls.find((c) => c.init?.method === 'POST');
    const metadata = (createCall?.init?.headers as Record<string, string>)['Upload-Metadata'];
    const namePart = metadata.split(',').find((p) => p.trim().startsWith('name '));
    if (!namePart) throw new Error('expected a `name` Upload-Metadata part');
    const b64 = namePart.trim().slice('name '.length);
    // The server decodes base64 as UTF-8; assert it recovers the exact title.
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(title);
  });

  it('omits the name (does not throw) when the title is a malformed surrogate', async () => {
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } })],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '1' } })],
    });
    const { uploadChunk } = createChunkStub([]);
    // A lone high surrogate (e.g. a title pasted truncated mid-emoji) would make
    // encodeURIComponent throw; the upload must still succeed, just without name.
    await expect(
      uploadViaTus({
        server: SERVER,
        token: null,
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        name: 'oops \uD83D',
        file: fakeFile(1) as never,
        fetchImpl,
        uploadChunk,
      }),
    ).resolves.toBeDefined();
    const createCall = calls.find((c) => c.init?.method === 'POST');
    const metadata = (createCall?.init?.headers as Record<string, string>)['Upload-Metadata'];
    expect(metadata.split(',').some((p) => p.trim().startsWith('name '))).toBe(false);
  });

  it('rejects a Location header that redirects to a different origin than the paired server', async () => {
    // A malicious or compromised paired server could otherwise redirect every
    // subsequent HEAD/PATCH/DELETE (each carrying the bearer capability
    // token) to an attacker-controlled host by returning an absolute
    // Location on a different origin.
    const file = fakeFile(5);
    const { fetchImpl } = createFetchStub({
      POST: [
        new Response(null, { status: 201, headers: { location: 'https://evil.example/collect' } }),
      ],
    });
    const { uploadChunk } = createChunkStub([]);

    await expect(
      uploadViaTus({
        server: SERVER,
        token: 'tok',
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }),
    ).rejects.toBeInstanceOf(TusUploadError);
  });

  it('accepts a Location header that is same-origin but on a different path prefix', async () => {
    const file = fakeFile(5);
    const { fetchImpl } = createFetchStub({
      POST: [
        new Response(null, { status: 201, headers: { location: '/other-prefix/upload/abc' } }),
      ],
      HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '5' } })],
    });
    const { uploadChunk } = createChunkStub([]);

    const result = await uploadViaTus({
      server: SERVER,
      token: 'tok',
      artifactId: ARTIFACT_ID,
      filename: 'clip.mp4',
      kind: 'video',
      file: file as never,
      fetchImpl,
      uploadChunk,
    });
    expect(result.resourceUrl).toBe('https://vault.example.test/other-prefix/upload/abc');
  });

  describe('redirect handling', () => {
    // `resolveLocation` only validates the *application-level* `Location`
    // header returned in a 201 body from `createUpload`. Without `redirect:
    // 'manual'` on the follow-up HEAD/PATCH/DELETE requests, a real fetch
    // implementation would otherwise follow an actual HTTP 3xx there
    // transparently, resending the bearer token to whatever host a
    // compromised or MITM'd paired server names, before tus-client ever sees
    // a response to inspect. These assert that never happens.

    it('rejects rather than following a redirect target on the offset HEAD request', async () => {
      const file = fakeFile(20);
      const { fetchImpl, leaked } = createRedirectFollowingFetchStub(
        {
          POST: [
            new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } }),
          ],
          HEAD: [{ to: 'https://evil.example/collect' }],
        },
        () => new Response(null, { status: 200, headers: { 'upload-offset': '20' } }),
      );
      const { uploadChunk } = createChunkStub([]);

      await expect(
        uploadViaTus({
          server: SERVER,
          token: 'tok',
          artifactId: ARTIFACT_ID,
          filename: 'clip.mp4',
          kind: 'video',
          file: file as never,
          fetchImpl,
          uploadChunk,
        }),
      ).rejects.toBeInstanceOf(TusUploadError);

      expect(leaked).toHaveLength(0);
    });

    it('rejects rather than following a redirect target on cancelTusUpload', async () => {
      const { fetchImpl, leaked } = createRedirectFollowingFetchStub(
        { DELETE: [{ to: 'https://evil.example/collect' }] },
        () => new Response(null, { status: 204 }),
      );

      await expect(
        cancelTusUpload(`${SERVER}/upload/abc`, 'tok', fetchImpl),
      ).rejects.toBeInstanceOf(TusUploadError);

      expect(leaked).toHaveLength(0);
    });

    // The PATCH runs in a native task, not `fetch`: on iOS its background session follows a
    // redirect itself and reports `redirected`; on Android it doesn't follow, so the 3xx comes back.
    it.each([
      ['a followed redirect that answered 204', { ...chunkOk(20), redirected: true }, undefined],
      ['a followed redirect that answered 401', { status: 401, redirected: true }, undefined],
      ['a followed redirect that answered 404', { status: 404, redirected: true }, undefined],
      ['a followed redirect whose task then failed', { status: 0, redirected: true }, undefined],
      ['a 307', { status: 307, headers: { Location: 'https://evil.example/collect' } }, 307],
      ['a 302', { status: 302, headers: { Location: 'https://evil.example/collect' } }, 302],
    ])('fails a PATCH answered by %s once, without retrying', async (_, answer, statusCode) => {
      const file = fakeFile(20);
      const { fetchImpl, calls } = createFetchStub({
        POST: [
          new Response(null, { status: 201, headers: { location: '/pulsevault/upload/abc' } }),
        ],
        HEAD: [new Response(null, { status: 200, headers: { 'upload-offset': '0' } })],
      });
      const { uploadChunk, calls: chunkCalls } = createChunkStub([answer, chunkOk(20)]);

      const error = await uploadViaTus({
        server: SERVER,
        token: 'tok',
        artifactId: ARTIFACT_ID,
        filename: 'clip.mp4',
        kind: 'video',
        file: file as never,
        fetchImpl,
        uploadChunk,
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(TusUploadError);
      expect(error).toMatchObject({
        message: 'Server returned a redirect instead of a direct response',
        retryable: false,
      });
      // A followed redirect's status is the other server's: it can't ask for a token refresh
      // (401) or a renewed upload (404).
      expect((error as TusUploadError).statusCode).toBe(statusCode);
      expect(chunkCalls).toHaveLength(1);
      expect(calls.filter((c) => c.init?.method === 'HEAD')).toHaveLength(1);
    });
  });
});

describe('cancelTusUpload', () => {
  it('sends a DELETE with the bearer token', async () => {
    const { fetchImpl, calls } = createFetchStub({ DELETE: [new Response(null, { status: 204 })] });
    await cancelTusUpload(`${SERVER}/upload/abc`, 'tok', fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.method).toBe('DELETE');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('treats an already-gone resource (404/410) as a successful cancel', async () => {
    for (const status of [404, 410]) {
      const { fetchImpl } = createFetchStub({ DELETE: [new Response(null, { status })] });
      await expect(
        cancelTusUpload(`${SERVER}/upload/abc`, 'tok', fetchImpl),
      ).resolves.toBeUndefined();
    }
  });

  it('rejects when the server does not confirm the cancel (reservation may still be live)', async () => {
    const { fetchImpl } = createFetchStub({ DELETE: [new Response(null, { status: 500 })] });
    await expect(cancelTusUpload(`${SERVER}/upload/abc`, 'tok', fetchImpl)).rejects.toMatchObject({
      statusCode: 500,
      retryable: true,
    });
  });
});

describe('client identity and protocol checks (PROTOCOL.md §7.2)', () => {
  const created = () =>
    new Response(null, { status: 201, headers: { location: `${SERVER}/upload/abc` } });
  const headAt = (offset: number) =>
    new Response(null, { status: 200, headers: { 'upload-offset': String(offset) } });

  it('sends Pulse-Client on every request and appVersion in Upload-Metadata', async () => {
    setClientIdentity({ version: '2.1.0', build: '45', platform: 'ios' });
    const { fetchImpl, calls } = createFetchStub({ POST: [created()], HEAD: [headAt(0)] });
    const chunks = createChunkStub([chunkOk(8)]);
    await uploadViaTus({
      server: SERVER,
      token: 'tok',
      artifactId: ARTIFACT_ID,
      filename: 'draft.mp4',
      kind: 'video',
      file: fakeFile(8) as never,
      fetchImpl,
      uploadChunk: chunks.uploadChunk,
    });
    const expected = 'Pulse/2.1.0 (45; ios); protocol=1-2';
    for (const call of calls) {
      expect((call.init?.headers as Record<string, string>)['Pulse-Client']).toBe(expected);
    }
    expect(chunks.calls[0]?.headers['Pulse-Client']).toBe(expected);
    const metadata = (calls[0]?.init?.headers as Record<string, string>)['Upload-Metadata'];
    const appVersion = metadata
      .split(',')
      .find((pair) => pair.startsWith('appVersion '))
      ?.split(' ')[1];
    expect(appVersion && Buffer.from(appVersion, 'base64').toString('utf8')).toBe('2.1.0 (45)');
  });

  it('turns 426 Upgrade Required into a terminal "update Pulse" error, without retrying', async () => {
    const body = JSON.stringify({
      error: 'This server needs a client that speaks upload protocol 3.',
      minSupportedVersion: 3,
      maxSupportedVersion: 3,
    });
    const { fetchImpl, calls } = createFetchStub({
      POST: [new Response(body, { status: 426, headers: JSON_HEADERS })],
    });
    const failure = await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'draft.mp4',
      kind: 'video',
      file: fakeFile(8) as never,
      fetchImpl,
      uploadChunk: createChunkStub([]).uploadChunk,
    }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TusUploadError);
    expect((failure as TusUploadError).retryable).toBe(false);
    expect((failure as TusUploadError).statusCode).toBe(426);
    expect((failure as TusUploadError).message).toBe(
      'This server needs a newer version of Pulse. Update the app and try again.',
    );
    expect(calls).toHaveLength(1);
  });

  it('treats a 426 on a PATCH the same way', async () => {
    const { fetchImpl } = createFetchStub({ POST: [created()], HEAD: [headAt(0)] });
    const failure = await uploadViaTus({
      server: SERVER,
      token: null,
      artifactId: ARTIFACT_ID,
      filename: 'draft.mp4',
      kind: 'video',
      file: fakeFile(8) as never,
      fetchImpl,
      uploadChunk: createChunkStub([{ status: 426 }]).uploadChunk,
    }).catch((e: unknown) => e);
    expect((failure as TusUploadError).retryable).toBe(false);
    expect((failure as TusUploadError).statusCode).toBe(426);
  });
});
