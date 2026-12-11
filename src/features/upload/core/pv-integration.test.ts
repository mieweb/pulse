/**
 * Cross-repo integration suite: the app's REAL pairing and upload code, over real HTTP, against
 * the REAL pulsevault server built from the pinned submodule (scripts/pv-test-server.mjs). This
 * is the contract both repos depend on: a pairing link the server mints must parse in the app,
 * the server's /capabilities must pass the app's check, and a pulse must upload and come back
 * byte for byte.
 *
 * Opt-in: `PULSE_INTEGRATION=1 npx jest pv-integration`. Needs the submodule built
 * (`cd pulsevault-mieweb && npm ci && npm run build`); self-skips with a warning otherwise so
 * plain runs stay green. `PV_CORE=<path to core.js>` runs it against another pulsevault build
 * instead, e.g. the latest npm release (CI does both).
 *
 * The byte-carrying PATCH is a plain fetch here (Node can send raw bodies; the native
 * URLSession/OkHttp task exists for React Native's benefit), so every request on the wire is
 * byte-identical to production traffic.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The wire test pairs a link the way the app does; core code itself never imports pairing.
// eslint-disable-next-line import/no-restricted-paths
import { parseUploadDeepLink, type UploadDeepLink } from '@/features/upload/pairing/deep-link';
// eslint-disable-next-line import/no-restricted-paths
import { pairConfirmedLink } from '@/features/upload/pairing/pair-confirmed-link';

// Exercise the standalone endpoint adapter in the same wire suite as the upload protocol.
// eslint-disable-next-line import/no-restricted-paths
import { pulseVaultProvider } from '@/features/endpoints/pulsevault';
import { addDestination } from '@/db/destinations';

import { acceptsSingleFileMp4, checkCapabilities } from './capabilities';
import { setClientIdentity } from './client-identity';
import { checkToken } from './token-check';
import { TusUploadError, uploadViaTus, type ArtifactKind, type UploadChunk } from './tus-client';
import { requestViewLink } from './view-link';

// The server calls run over real HTTP. Only Expo's local reservation store and
// its UI notification are replaced; the reservation is written once the user selects Save.
jest.mock('expo-constants', () => ({ expoConfig: { extra: {} } }));
jest.mock('@/db/destinations', () => ({ addDestination: jest.fn(async () => 'saved') }));
jest.mock('@/features/upload/pairing/use-destinations', () => ({
  reloadDestinationTokens: jest.fn(),
}));
jest.mock('@/features/upload/pairing/handled-links', () => ({
  rememberHandledLink: jest.fn(async () => {}),
}));

const ROOT = path.resolve(__dirname, '../../../..');
const DIST = process.env.PV_CORE
  ? path.resolve(process.env.PV_CORE)
  : path.join(ROOT, 'pulsevault-mieweb/dist/core.js');
const SERVER_SCRIPT = path.join(ROOT, 'scripts/pv-test-server.mjs');
const ENABLED = process.env.PULSE_INTEGRATION === '1';
const HAVE_DIST = existsSync(DIST);

/**
 * The server build's spec revision (`pulseProtocol.version` in its package.json, which is where
 * the server reads it too), known up front so tests of newer protocol features are reported as
 * skipped against an older server rather than passing without running. Releases from before the
 * field speak 1.0.
 */
function serverRevision(): [major: number, minor: number] {
  try {
    const pkg = JSON.parse(readFileSync(path.join(path.dirname(DIST), '../package.json'), 'utf8'));
    const [major, minor] = String(pkg.pulseProtocol?.version ?? '1.0')
      .split('.')
      .map(Number);
    return [major, minor];
  } catch {
    return [1, 0];
  }
}
const [SERVER_MAJOR, SERVER_MINOR] = serverRevision();

/** `it` if the server speaks protocol `major.minor` or later, else `it.skip`. */
const itSince = (major: number, minor: number) =>
  SERVER_MAJOR > major || (SERVER_MAJOR === major && SERVER_MINOR >= minor) ? it : it.skip;

/** Minimal MP4-family header (ftyp box) so the server's sniffer accepts the video. */
function makeMp4(size: number): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  ]);
  const body = Buffer.alloc(size);
  header.copy(body, 0);
  for (let i = header.length; i < size; i++) body[i] = i & 0xff;
  return body;
}

const md5 = (buf: Buffer) => `md5:${createHash('md5').update(buf).digest('hex')}`;

/** Real-wire UploadChunk: PATCHes the byte range with fetch, exactly like production headers. */
function bufferChunkUploader(bytes: Buffer): UploadChunk {
  return async ({ resourceUrl, offset, chunkBytes, headers, signal, onProgress }) => {
    const body = bytes.subarray(offset, offset + chunkBytes);
    const res = await fetch(resourceUrl, {
      method: 'PATCH',
      redirect: 'manual',
      signal,
      headers,
      // Node's fetch accepts Uint8Array bodies; the app's RN-flavored BodyInit
      // typings just don't know that in this node-only suite.
      body: body as unknown as BodyInit,
    });
    onProgress?.(body.length);
    const outHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    await res.arrayBuffer().catch(() => undefined);
    return { status: res.status, headers: outHeaders };
  };
}

/**
 * A new token for an artifact the server already has an upload for, signed as
 * scripts/pv-test-server.mjs signs its pairing tokens (its secret, key id and issuer): what the
 * host's `refreshUploadToken` hands an embedded job after a relaunch. It lives longer than the
 * pairing token (20 min), so it differs from it even within the same second. Minted in a child
 * process, because the server's core is an ES module.
 */
function remintToken(artifactId: string, ref?: string): string {
  const script = `
    const { issueCapabilityToken } = await import(${JSON.stringify(pathToFileURL(DIST).href)});
    process.stdout.write(issueCapabilityToken(${JSON.stringify(artifactId)}, 'pv-integration-secret', {
      keyId: 'pv-integration', issuer: 'pv-integration', expirySeconds: 1200, ref: ${JSON.stringify(ref)},
    }));`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
  });
}

const describeIf = ENABLED && HAVE_DIST ? describe : describe.skip;
if (ENABLED && !HAVE_DIST) {
  console.warn(
    `pv-integration: ${DIST} not found — skipping. Run \`cd pulsevault-mieweb && npm ci && npm run build\`.`,
  );
}

/** Spawn scripts/pv-test-server.mjs; resolves to its origin once it prints its port. */
async function spawnServer(): Promise<{ child: ChildProcess; origin: string }> {
  const child = spawn(process.execPath, [SERVER_SCRIPT], { stdio: ['pipe', 'pipe', 'inherit'] });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('pv-test-server did not start')), 10_000);
    let buffer = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const match = buffer.match(/PV_PORT=(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.on('exit', (code) => reject(new Error(`pv-test-server exited early (${code})`)));
  });
  return { child, origin: `http://127.0.0.1:${port}` };
}

async function stopServer(child: ChildProcess): Promise<void> {
  child.stdin?.end();
  await new Promise((resolve) => {
    child.on('exit', resolve);
    setTimeout(() => {
      child.kill('SIGTERM');
      resolve(undefined);
    }, 2000);
  });
}

describeIf('pulsevault integration (real server, real wire)', () => {
  jest.setTimeout(30_000);
  let child: ChildProcess;
  let origin: string;

  beforeAll(async () => {
    ({ child, origin } = await spawnServer());
    // As the app does at startup: every request says which build this is (Pulse-Client) and
    // every upload records it (appVersion).
    setClientIdentity({ version: '2.1.0', build: '45', platform: 'ios' });
  });

  afterAll(async () => {
    await stopServer(child);
  });

  /** Pair like a device does: the server mints a link, the app parses it. */
  async function pair(): Promise<UploadDeepLink> {
    const { link } = (await (await fetch(`${origin}/pair`)).json()) as { link: string };
    const parsed = parseUploadDeepLink(link);
    if (!parsed.ok) throw new Error(`pairing link rejected: ${parsed.reason}`);
    return parsed.link;
  }

  const upload = (
    link: UploadDeepLink,
    bytes: Buffer,
    artifact: {
      artifactId: string;
      filename: string;
      kind: ArtifactKind;
      relatedTo?: string;
      pulseFormat?: 'mp4-v1';
    },
    token: string | null = link.token,
  ) =>
    uploadViaTus({
      server: link.server,
      token,
      ...artifact,
      checksum: md5(bytes),
      file: { size: bytes.length } as never,
      uploadChunk: bufferChunkUploader(bytes),
    });

  const download = async (link: UploadDeepLink, artifactId: string) => {
    const res = await fetch(`${link.server}/artifacts/${artifactId}`, {
      headers: { Authorization: `Bearer ${link.token}` },
    });
    return { res, bytes: Buffer.from(await res.arrayBuffer()) };
  };

  it("pairs: the server's link parses in the app and its /capabilities passes the app's check", async () => {
    const link = await pair();
    expect(link.server).toBe(`${origin}/pulsevault`);
    expect(link.token).toBeTruthy();

    const caps = await checkCapabilities(link.server);
    expect(caps.ok).toBe(true);
    expect(acceptsSingleFileMp4(caps)).toBe(
      SERVER_MAJOR > 2 || (SERVER_MAJOR === 2 && SERVER_MINOR >= 8),
    );
  });

  it('registers the real server, preserves a supplied reservation and rechecks the server independently', async () => {
    const { link } = (await (await fetch(origin + '/pair')).json()) as { link: string };
    const parsed = parseUploadDeepLink(link);
    if (!parsed.ok) throw new Error('The server issued an unreadable pairing link.');
    const signal = new AbortController().signal;
    const { server, artifactId, token } = parsed.link;
    for (const input of [server, link]) {
      const review = pulseVaultProvider.prepare!(input);
      expect(review.message).toContain(server);
      expect(review.message).not.toContain(token!);
      const choices = await review.connect(signal);
      expect(choices.resources.map((r) => r.id)).toEqual([server]);
      const saved = await choices.select(server, signal);
      expect(saved).toMatchObject({
        providerId: 'pulsevault',
        serviceUrl: server,
        status: 'link-only',
        resourceId: '',
        permissions: [],
      });
      expect(JSON.stringify(saved)).not.toContain(artifactId);
      const checked = await pulseVaultProvider.check!(
        { ...saved, id: 'local', enabled: true, nickname: null, grantId: null },
        null,
        signal,
      );
      expect(checked).toMatchObject({
        status: 'link-only',
        serviceUrl: server,
        lastCheckedAt: expect.any(Number),
      });
    }
    expect(addDestination).toHaveBeenCalledTimes(1);
    expect(addDestination).toHaveBeenCalledWith(parsed.link, undefined, expect.any(Function));
  });

  itSince(2, 7)('accepts the signed place token of a native handoff before upload', async () => {
    const { artifactId, server } = await pair();
    const ref = 'ticket-42';
    const token = remintToken(artifactId, ref);
    const nativeReturn = 'timehuddle-dev-feature-a-0123456789://open/app/tickets/42?team=t1';
    // TimeHuddle appends its build-specific fragment field to the standard pairing parameters.
    const params = new URLSearchParams({ v: '1', artifactId, server, token, nativeReturn });
    const link = parseUploadDeepLink(
      `https://mieweb.github.io/pulse/open#${params}`,
      'mieweb.github.io',
    );
    expect(link).toMatchObject({
      ok: true,
      link: { place: { ref, nativeReturnUrl: nativeReturn } },
    });
    expect(await checkToken({ server, artifactId, token })).toBe('accepted');

    // Saving a reservation pasted into Endpoints consents only to the upload.
    const signal = new AbortController().signal;
    const choices = await pulseVaultProvider.prepare!(`pulsecam://?${params}`).connect(signal);
    await choices.select(server, signal);
    expect(addDestination).toHaveBeenLastCalledWith(
      expect.objectContaining({ artifactId }),
      expect.objectContaining({ ref, nativeReturnUrl: null }),
      expect.any(Function),
    );

    // The pairing sheet's explicit approval can register the return for this accepted token.
    if (!link.ok) throw new Error('Invalid signed place link');
    expect(await pairConfirmedLink(link.link, { approvedReturn: nativeReturn })).toEqual({
      ok: true,
    });
    expect(addDestination).toHaveBeenLastCalledWith(
      expect.objectContaining({ artifactId }),
      expect.objectContaining({ ref, nativeReturnUrl: nativeReturn }),
      expect.any(Function),
    );
  });

  itSince(2, 8)(
    'delivers a marked, chaptered MP4 with embedded captions and credits as one artifact',
    async () => {
      const link = await pair();
      expect(acceptsSingleFileMp4(await checkCapabilities(link.server))).toBe(true);
      const bytes = readFileSync(path.join(ROOT, 'pages/examples/pulse-beats/example.mp4'));
      await upload(link, bytes, {
        artifactId: link.artifactId,
        filename: 'published.mp4',
        kind: 'video',
        pulseFormat: 'mp4-v1',
      });
      const result = await download(link, link.artifactId);
      expect(result.res.status).toBe(200);
      expect(result.res.headers.get('content-type')).toBe('video/mp4');
      expect(result.bytes.equals(bytes)).toBe(true);
    },
  );

  it('uploads a pulse — the video plus its captions, beat manifest and thumbnail — under one token, byte for byte', async () => {
    const link = await pair();
    const video = makeMp4(64 * 1024);
    const captions = Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhello\n');
    const manifest = Buffer.from(
      JSON.stringify({
        version: 1,
        type: 'beat-manifest',
        durationMs: 1000,
        beats: [{ segmentId: 's0', order: 0, startMs: 0, endMs: 1000 }],
      }),
    );
    const thumbnail = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00,
    ]);

    // Same order as the app: the small related artifacts first, the video (the anchor) last.
    const related = [
      { bytes: captions, filename: 'draft.vtt', kind: 'captions' as const },
      { bytes: manifest, filename: 'draft-beats.pulse', kind: 'project' as const },
      { bytes: thumbnail, filename: 'draft.jpg', kind: 'thumbnail' as const },
    ].map((a) => ({ ...a, artifactId: randomUUID(), relatedTo: link.artifactId }));
    for (const { bytes, ...artifact } of related) await upload(link, bytes, artifact);
    await upload(link, video, {
      artifactId: link.artifactId,
      filename: 'draft.mp4',
      kind: 'video',
    });

    const served = await download(link, link.artifactId);
    expect(served.res.status).toBe(200);
    expect(served.res.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.compare(served.bytes, video)).toBe(0);
    for (const { artifactId, bytes } of related) {
      const got = await download(link, artifactId);
      expect(got.res.status).toBe(200);
      expect(Buffer.compare(got.bytes, bytes)).toBe(0);
    }
  });

  it('resumes a paused upload through HEAD + PATCH with a re-minted token, and completes it once', async () => {
    const link = await pair();
    const video = makeMp4(64 * 1024);
    const artifact = { artifactId: link.artifactId, filename: 'draft.mp4', kind: 'video' as const };

    // First process: the first half lands, then the app is killed before the second PATCH.
    let resourceUrl = '';
    const firstHalf = bufferChunkUploader(video);
    let calls = 0;
    const failure = await uploadViaTus({
      server: link.server,
      token: link.token,
      ...artifact,
      checksum: md5(video),
      file: { size: video.length } as never,
      chunkSizeBytes: video.length / 2,
      onResourceCreated: (url) => {
        resourceUrl = url;
      },
      uploadChunk: async (params) => {
        if (calls++ === 0) return firstHalf(params);
        throw new TusUploadError('killed', { retryable: false });
      },
    }).catch((e: unknown) => e);
    expect((failure as Error).message).toBe('killed');

    // Relaunch: the job's token died with the process; the host mints another for the artifact.
    const fresh = remintToken(link.artifactId);
    expect(fresh).not.toBe(link.token);
    const patches: number[] = [];
    const uploader = bufferChunkUploader(video);
    const resumed = await uploadViaTus({
      server: link.server,
      token: fresh,
      ...artifact,
      file: { size: video.length } as never,
      resumeUrl: resourceUrl,
      uploadChunk: (params) => {
        patches.push(params.offset);
        expect(params.headers.Authorization).toBe(`Bearer ${fresh}`);
        return uploader(params);
      },
    });
    expect(resumed.resourceUrl).toBe(resourceUrl);
    // The resume sent only the second half, from the server's offset.
    expect(patches).toEqual([video.length / 2]);

    const served = await download(link, link.artifactId);
    expect(Buffer.compare(served.bytes, video)).toBe(0);
    const events = (await (await fetch(`${origin}/events`)).json()) as {
      phase: string;
      artifactId: string;
    }[];
    expect(
      events.filter((e) => e.phase === 'complete' && e.artifactId === link.artifactId),
    ).toHaveLength(1);
  });

  it('answers a second create of an artifact that has an unfinished upload with a 409, not a refusal', async () => {
    // A create whose 201 the app never saw (killed right after it, or the answer was lost): the
    // job has no upload URL, so its relaunch creates again. PulseVault takes the idle upload over
    // only after `reclaim.idleSeconds` (300 s); before that it answers 409, which the job loop
    // (runner.ts) waits out instead of failing the job.
    const link = await pair();
    const video = makeMp4(16 * 1024);
    const artifact = { artifactId: link.artifactId, filename: 'draft.mp4', kind: 'video' as const };
    let created = '';
    const killed = await uploadViaTus({
      server: link.server,
      token: link.token,
      ...artifact,
      file: { size: video.length } as never,
      onResourceCreated: (url) => {
        created = url;
      },
      uploadChunk: async () => {
        throw new TusUploadError('killed', { retryable: false });
      },
    }).catch((e: unknown) => e);
    expect((killed as Error).message).toBe('killed');
    expect(created).toBeTruthy();

    const again = await upload(link, video, artifact).catch((e: unknown) => e);
    expect(again).toBeInstanceOf(TusUploadError);
    expect((again as TusUploadError).statusCode).toBe(409);
    expect((again as TusUploadError).retryable).toBe(false);
  });

  itSince(2, 2)(
    "mints a read-only view link that opens the video and can't delete it (protocol 2.2+)",
    async () => {
      const link = await pair();
      const caps = await checkCapabilities(link.server);
      expect(caps.ok && caps.capabilities.viewLinks).toBe(true);
      const video = makeMp4(16 * 1024);
      await upload(link, video, {
        artifactId: link.artifactId,
        filename: 'draft.mp4',
        kind: 'video',
      });

      const view = await requestViewLink({
        server: link.server,
        artifactId: link.artifactId,
        token: link.token,
      });
      expect(view).not.toBeNull();
      expect(view!.expiresAt).toBeGreaterThan(Date.now());

      const watched = await fetch(view!.url);
      expect(watched.status).toBe(200);
      expect(Buffer.compare(Buffer.from(await watched.arrayBuffer()), video)).toBe(0);

      // Safe to share: it can't delete the video.
      const viewToken = new URL(view!.url).searchParams.get('token');
      const removed = await fetch(`${link.server}/artifacts/${link.artifactId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${viewToken}` },
      });
      expect(removed.status).toBe(403);
    },
  );

  it("refuses an upload without the pairing token, or with another pulse's token — terminally", async () => {
    const link = await pair();
    const other = await pair();
    const video = makeMp4(16 * 1024);
    const artifact = { artifactId: link.artifactId, filename: 'draft.mp4', kind: 'video' as const };

    for (const token of [null, other.token]) {
      const failure = await upload(link, video, artifact, token).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(TusUploadError);
      expect((failure as TusUploadError).retryable).toBe(false);
    }
  });

  itSince(2, 1)('records which app build made each upload (protocol 2.1+)', async () => {
    const link = await pair();
    const video = makeMp4(16 * 1024);
    await upload(link, video, {
      artifactId: link.artifactId,
      filename: 'draft.mp4',
      kind: 'video',
    });
    const events = (await (await fetch(`${origin}/events`)).json()) as {
      phase: string;
      artifactId: string;
      appVersion?: string;
    }[];
    const complete = events.find((e) => e.phase === 'complete' && e.artifactId === link.artifactId);
    expect(complete?.appVersion).toBe('2.1.0 (45)');
  });

  itSince(2, 1)(
    'tells an app that is too old to update, instead of failing partway (protocol 2.1+)',
    async () => {
      const link = await pair();
      const res = await fetch(`${link.server}/upload`, {
        method: 'POST',
        headers: {
          'Tus-Resumable': '1.0.0',
          'Upload-Length': '16',
          'Pulse-Client': 'Pulse/1.9.0 (30; ios); protocol=1',
          Authorization: `Bearer ${link.token}`,
        },
      });
      expect(res.status).toBe(426);
    },
  );
});
