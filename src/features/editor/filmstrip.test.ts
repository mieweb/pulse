import { afterEach, expect, it, jest } from '@jest/globals';

import { framesOf, nearHeldFrameMs, useFrames as renderFrames, type FrameWant } from './filmstrip';

let mockUnmount: (() => void) | undefined;
jest.mock('react', () => ({
  useEffect: (setup: () => void | (() => void)) => {
    const cleanup = setup();
    if (cleanup) mockUnmount = cleanup;
  },
  useSyncExternalStore: () => 0,
}));
jest.mock('react-native', () => ({ PixelRatio: { get: () => 1 }, Platform: { OS: 'android' } }));
jest.mock('./clip-tile', () => ({ FILM_HEIGHT: 46 }));
jest.mock('@/utils/storage-root', () => ({ cacheDir: () => '/cache' }));
jest.mock('expo-file-system', () => ({
  Directory: class {
    create() {}
  },
  File: class {
    create() {}
    write() {}
    bytes() {
      return mockRead();
    }
  },
}));
const mockRead = jest.fn(async () => new Uint8Array([1]));
jest.mock('@shopify/react-native-skia', () => ({
  Skia: { Data: { fromBytes: () => ({}) }, Image: { MakeImageFromEncoded: () => ({}) } },
}));
jest.mock(
  '@mieweb/pulse-editor',
  () => ({
    frames: (uri: string, options: { timesMs: number[]; toleranceMs: number }) =>
      mockGrab(uri, options),
  }),
  { virtual: true },
);
const mockGrab = jest.fn(
  async (_uri: string, { timesMs, toleranceMs }: { timesMs: number[]; toleranceMs: number }) =>
    timesMs.map((timeMs) => ({
      timeMs,
      actualMs: Math.max(0, timeMs - Math.min(toleranceMs, 100)),
      data: [1],
    })),
);

function want(uri: string, sourceMs: number, heldMs?: number): FrameWant {
  return { id: uri, uri, sourceMs, heldMs, nearStep: 125, near: [] };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
afterEach(() => {
  mockUnmount?.();
  mockGrab.mockClear();
  mockRead.mockClear();
});

it('prefetches a held frame as its tail enters the near window, even when the motion is already offscreen', async () => {
  const hold = { sourceMs: 2000, durationMs: 1500 };
  const request = (from: number, to: number) =>
    want('clip', 3000, nearHeldFrameMs(hold, 4500, from, to));
  renderFrames([request(0, 3000)]);
  await flush();
  expect(framesOf('clip').times).toEqual([0, 1900]); // Only the two coarse keyframes.
  renderFrames([request(3600, 4000)]);
  await flush();
  expect(mockGrab.mock.lastCall).toEqual([
    'clip',
    expect.objectContaining({ timesMs: [2000], toleranceMs: 0 }),
  ]);
  expect(framesOf('clip').times).toEqual([0, 2000]);
  expect(request(4500, 5000).heldMs).toBeUndefined();
  expect(nearHeldFrameMs(undefined, 4500, 3600, 4000)).toBeUndefined();
});

it('decodes the current viewport after two scroll updates arrive before a batch starts', async () => {
  renderFrames([want('previous', 100, 99)]);
  renderFrames([want('current', 100, 99)]);
  await flush();
  expect(mockGrab.mock.calls.map(([uri]) => uri)).toEqual(['current', 'current']);
  expect(framesOf('current').times).toContain(99);
});

it('loads an exact held frame even when the background keyframe lookup failed', async () => {
  mockGrab.mockResolvedValueOnce([]);
  renderFrames([want('missing-keyframe', 100)]);
  await flush();
  renderFrames([want('missing-keyframe', 100, 0)]);
  await flush();
  expect(framesOf('missing-keyframe').times).toEqual([0]);
});

it('releases offscreen pins and does not keep decoding evicted coarse previews', async () => {
  // More than the 400-image budget, as when a zoomed-out viewport shows hundreds of short beats.
  const all = Array.from({ length: 405 }, (_, i) => want(`short-${i}`, 100, 99));
  // Let the test regain control even if a future cache regression repeatedly fetches the same image.
  const first = mockGrab.getMockImplementation()!;
  mockGrab.mockImplementation(async (uri, options) => {
    if (mockGrab.mock.calls.length > all.length * 3) throw Error('repeated thumbnail decode');
    return first(uri, options);
  });
  try {
    renderFrames(all);
    await flush();
    expect(all.filter((clip) => framesOf(clip.uri).times.includes(99))).toHaveLength(all.length);
    const calls = mockGrab.mock.calls.length;
    const reads = mockRead.mock.calls.length;
    renderFrames(
      all.map((clip, i) => (i === all.length - 1 ? clip : { ...clip, heldMs: undefined })),
    );
    await flush();
    expect(all.reduce((n, c) => n + framesOf(c.uri).times.length, 0)).toBeLessThanOrEqual(400);
    expect(framesOf(all[all.length - 1].uri).times).toContain(99);
    expect(mockGrab).toHaveBeenCalledTimes(calls);
    expect(mockRead).toHaveBeenCalledTimes(reads);
    renderFrames(all);
    await flush();
    mockUnmount?.();
    expect(all.reduce((n, c) => n + framesOf(c.uri).times.length, 0)).toBeLessThanOrEqual(400);
  } finally {
    mockGrab.mockImplementation(first);
  }
});
