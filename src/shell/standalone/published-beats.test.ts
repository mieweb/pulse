import { beforeEach, expect, it, jest } from '@jest/globals';
import { Buffer } from 'buffer';
import { fetch } from 'expo/fetch';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { sampleCard } from '@/test-support/title-card-fixture';
import { planPublishedMp4 } from '@/features/export/published-mp4';
import { publishedBeats } from './published-beats';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
const mockFetch = jest.mocked(fetch);
const uri = 'https://vault.example/artifacts/example?token=read-only';
const source = readFileSync(resolve(__dirname, '../../../pages/examples/pulse-beats/example.mp4'));
const { prefix } = planPublishedMp4(
  source.length,
  (start, size) => source.slice(start, start + size),
  {
    pulseId: 'work',
    publicationId: 'cut',
    beats: [
      { segmentId: 'one', startMs: 0, endMs: 17000, title: 'Résumé 🎬 <A & B> &lt;' },
      { segmentId: 'two', startMs: 17000, endMs: 36000 },
    ],
    captions: { lines: [], y: null },
  },
);
const expected = [
  { title: 'Résumé 🎬 <A & B> &lt;', startMs: 0 },
  { title: 'Beat 2', startMs: 17000 },
];

function serve(chunks: Buffer[], status = 206, range = `bytes 0-${prefix.length - 1}/*`) {
  const cancel = jest.fn<() => void>();
  const pull = jest.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    const chunk = chunks.shift();
    if (chunk) controller.enqueue(Uint8Array.from(chunk));
    else controller.close();
  });
  const stream = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
  const response = new Response(stream, { status, headers: { 'Content-Range': range } });
  mockFetch.mockResolvedValue(response as Awaited<ReturnType<typeof fetch>>);
  return { pull, cancel };
}

beforeEach(() => {
  mockFetch.mockReset();
});

it.each([200, 206])(
  'reads actual published markers and stops before the movie body (HTTP %i)',
  async (status) => {
    const { pull, cancel } = serve(
      [prefix.slice(0, 5), prefix.slice(5, 251), prefix.slice(251), Buffer.from('video')],
      status,
    );
    const signal = new AbortController().signal;
    expect(await publishedBeats(uri, signal)).toEqual(expected);
    expect(mockFetch).toHaveBeenCalledWith(uri, {
      signal: expect.any(AbortSignal),
      redirect: 'manual',
      credentials: 'omit',
      headers: { Range: 'bytes=0-1048575' },
    });
    expect(pull).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    expect(mockFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  },
);

it('reads the complete beat list before a large movie header and title card exhaust the 1 MiB window', async () => {
  const large = planPublishedMp4(
    source.length,
    (start, size) => source.slice(start, start + size),
    {
      pulseId: 'work',
      publicationId: 'cut',
      beats: [{ segmentId: 'one', startMs: 0, endMs: 36000, title: 'Chosen frame' }],
      // The description is carried by both the movie tags and XMP.
      description: 'a'.repeat(520000),
      titleCard: sampleCard,
      captions: { lines: [], y: null },
    },
  ).prefix;
  expect(large.length).toBeGreaterThan(1024 * 1024);
  expect(large.indexOf('uuid')).toBeLessThan(large.indexOf('moov'));
  const header = large.indexOf('mvhd');
  const { pull, cancel } = serve([
    large.slice(0, header),
    large.slice(header, header + 120),
    large.slice(header + 120),
  ]);
  expect(await publishedBeats(uri, new AbortController().signal)).toEqual([
    { title: 'Chosen frame', startMs: 0 },
  ]);
  expect(pull).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('reads beat titles when Android delivers empty chunks before or between MP4 bytes', async () => {
  const { pull, cancel } = serve([
    Buffer.alloc(0),
    prefix.slice(0, 32),
    Buffer.alloc(0),
    prefix.slice(32),
    Buffer.from('video'),
  ]);
  expect(await publishedBeats(uri, new AbortController().signal)).toEqual(expected);
  expect(pull).toHaveBeenCalledTimes(4);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('keeps legacy movies, truncated headers and missing metadata playable without beat buttons', async () => {
  const unknownUuid = Buffer.from(prefix);
  unknownUuid[unknownUuid.indexOf('uuid') + 4] ^= 1;
  for (const bytes of [
    Buffer.alloc(0),
    source,
    prefix.slice(0, 4),
    prefix.slice(0, prefix.indexOf('uuid') + 32),
    unknownUuid,
  ]) {
    serve([bytes]);
    expect(await publishedBeats(uri, new AbortController().signal)).toEqual([]);
  }
});

it.each([
  ['<xmpDM:startTime>17000', '<xmpDM:startTime>17001'],
  ['<xmpDM:startTime>17000', '<xmpDM:startTime>-1000'],
  ['<xmpDM:duration>19000', '<xmpDM:duration>99999'],
  ['<xmpDM:duration>19000', '<xmpDM:duration>00000'],
  ['<xmpDM:duration>19000', '<xmpDM:duration>18000'],
  ['<xmpDM:frameRate>f1000', '<xmpDM:frameRate>f0100'],
])('rejects inconsistent timestamps and timescales (%s becomes %s)', async (from, to) => {
  const malformed = Buffer.from(prefix);
  const index = malformed.indexOf(from);
  expect(index).toBeGreaterThan(0);
  malformed.write(to, index);
  serve([malformed]);
  expect(await publishedBeats(uri, new AbortController().signal)).toEqual([]);
});

it('does not read beyond the prefix budget on a server that ignores ranges', async () => {
  const bytes = Buffer.from(prefix);
  bytes.writeUInt32BE(4 * 1024 * 1024, bytes.indexOf('moov') - 4);
  const { pull, cancel } = serve([bytes, Buffer.alloc(2 * 1024 * 1024)], 200);
  expect(await publishedBeats(uri, new AbortController().signal)).toEqual([]);
  expect(pull).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('stops on redirects, denied access or a response that starts mid-file', async () => {
  for (const status of [302, 403, 206]) {
    const { pull } = serve([prefix], status, 'bytes 20-300/500');
    expect(await publishedBeats(uri, new AbortController().signal)).toEqual([]);
    expect(pull).not.toHaveBeenCalled();
  }
});

it('cancels an active lookup and skips one that was already aborted', async () => {
  const controller = new AbortController();
  const cancel = jest.fn<() => void>();
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(destination) {
        controller.abort();
        destination.enqueue(Uint8Array.from(prefix));
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  mockFetch.mockResolvedValue(new Response(stream) as Awaited<ReturnType<typeof fetch>>);
  expect(await publishedBeats(uri, controller.signal)).toEqual([]);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(await publishedBeats(uri, controller.signal)).toEqual([]);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
