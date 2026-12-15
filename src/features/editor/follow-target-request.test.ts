import { expect, it, jest } from '@jest/globals';

const mockReplace = jest.fn((): number => mockReplace.mock.calls.length);
const mockTrack = jest.fn<(id: number, uri: string, region: object) => Promise<number[]>>();
jest.mock('expo', () => ({
  requireOptionalNativeModule: () => ({
    supportsReferenceFrames: true,
    replaceTrackingRequest: mockReplace,
    trackTarget: mockTrack,
  }),
}));

// Load after the mock detector is initialized.
const { trackTarget } = jest.requireActual<
  typeof import('../../../modules/pulse-callout-detector')
>('../../../modules/pulse-callout-detector');
const region = { x: 0.25, y: 0.5, startMs: 0, endMs: 200, referenceMs: 0 };
it('an older editor closing leaves the newer native request active', async () => {
  const first = new AbortController();
  const second = new AbortController();
  let finishFirst!: (values: number[]) => void;
  let finishSecond!: (values: number[]) => void;
  mockTrack.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
  );
  mockTrack.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishSecond = resolve;
      }),
  );
  const older = trackTarget('file:///one.mp4', region, first.signal);
  const newer = trackTarget('file:///two.mp4', region, second.signal);
  first.abort();
  expect(mockReplace).toHaveBeenCalledTimes(2);
  finishFirst([0, 0, 0, 1, 1]);
  finishSecond([0, 0.25, 0.5, 1, 1, 0, 0.25, 0.5, 0.9, 1, 50, 0.25, 0.5, 0.2, 0]);
  await expect(older).rejects.toMatchObject({ name: 'AbortError' });
  await expect(newer).resolves.toEqual([
    [0, 0.25, 0.5, 0.9, true],
    [50, 0.25, 0.5, 0.2, false],
  ]);
});

it('uses the retained source frame even when a later locked frame did not refresh it', async () => {
  mockTrack.mockResolvedValueOnce([
    0, 0.2, 0.5, 1, 1, -1, 30, 0.3, 0.5, 0.9, 1, -1, 60, 0.4, 0.5, 0.6, 1, 1, 90, 0.5, 0.5, 0.2, 0,
    1, 120, 0.5, 0.5, 0, 0, -1,
  ]);
  const frames = await trackTarget(
    'file:///clip.mp4',
    { ...region, includeReferences: true },
    new AbortController().signal,
  );
  expect(frames.map((f) => f.recentReference)).toEqual([
    undefined,
    undefined,
    { ms: 30, x: 0.3, y: 0.5 },
    { ms: 30, x: 0.3, y: 0.5 },
    undefined,
  ]);
});
