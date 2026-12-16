import { beforeEach, expect, it, jest } from '@jest/globals';
import { followSamples, makeFollowTrack, type FollowSample } from '@/core/media/callout-follow';
import { stabilizationGeometry } from '@/core/media/stabilization-follow';
import type { CalloutData } from '@/core/media/callout';
import type { Step } from '@/core/types/editor-history';
import { renderKey } from '@/utils/segment-window';
import type { CalloutAnchor } from './callout-timing';
import type { Segment } from '@/db/schema';
import { useCallouts } from './use-callouts';

// Exercise a mounted editor's commands, with controlled native completion and DB transactions.
jest.mock('react', () => ({
  useRef: (value: unknown) => ({ current: value }),
  useState: (value: unknown) => [value, () => {}],
  useEffect: (mount: () => void) => mount(),
  useMemo: (read: () => unknown) => read(),
  useCallback: (fn: unknown) => fn,
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'edit-batch' }));
jest.mock('@/utils/file-store', () => ({ absolutize: (file: string) => 'file:///' + file }));
const mockFormat = { width: 1080, height: 1920, rotation: 0, fps: 25 };
const mockLoadRate = jest.fn<() => Promise<number>>();
jest.mock('./use-frame-rates', () => ({
  videoFormatFor: () => mockFormat,
  loadVideoFormat: async () => mockFormat,
  loadFrameRate: () => mockLoadRate(),
}));
let mockPast: Step[] = [];
jest.mock('./persistent-editor-history', () => ({
  editorUndoSession: () => ({
    store: {
      getState: () => ({ busy: false, past: mockPast }),
      beginBatch: () => {},
      endBatch: () => {},
    },
  }),
}));
jest.mock('./draft-writes', () => ({
  trackAtomicDraftWrite: (_: string, save: () => Promise<boolean>) => save(),
}));
const mockEdit = jest.fn<typeof import('@/db/callouts').editCallout>();
let mockRow: Segment;
jest.mock('@/db/callouts', () => ({
  calloutRowsQuery: () => ({ all: () => [mockRow] }),
  editCallout: (...args: Parameters<typeof mockEdit>) => mockEdit(...args),
}));
const mockToast = jest.fn();
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockToast }),
}));
jest.mock('@/utils/user-message', () => ({ userMessage: (e: Error) => e.message }));
const mockDeparture = jest.fn<() => Promise<number | null>>();
const mockTrack = jest.fn<typeof import('../../../modules/pulse-callout-detector').trackTarget>();
jest.mock('../../../modules/pulse-callout-detector', () => ({
  isTargetTrackingAvailable: true,
  isDepartureDetectionAvailable: true,
  detectDeparture: () => mockDeparture(),
  cancelDepartureDetection: () => {},
  trackTarget: (...args: Parameters<typeof mockTrack>) => mockTrack(...args),
}));

const video = { width: 320, height: 240, rotation: 90 };
const startMs = 5701.389,
  endMs = 5766.667,
  referenceMs = 5721.642;
const ref = { referenceMs, referenceX: 0.27, referenceY: 0.63, video };
const held: FollowSample = [5700, 0.27, 0.63, 1, true];
const next: FollowSample = [5800, 0.31, 0.55, 0.9, true];
const lost: FollowSample = [6180, 0.31, 0.55, 0.2, false];
const follow = makeFollowTrack({ ...ref, startMs, endMs }, [held]);
const original: CalloutData = {
  id: 'target',
  sourceLineage: 'source',
  type: 'circle',
  x: 0.8,
  y: 0.2,
  startMs,
  endMs,
  follow,
};

function mount(callout: CalloutData = original) {
  mockRow = {
    id: 'cut',
    voiceoverLineage: 'source',
    originalFilename: 'original.mp4',
    editedFilename: 'baked.mp4',
    durationMs: 10000,
    callouts: JSON.stringify([callout]),
  } as Segment;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Controlled hook harness for asynchronous editor commands.
  return useCallouts('draft', [mockRow], true);
}
beforeEach(() => {
  jest.clearAllMocks();
  mockPast = [];
  mockLoadRate.mockResolvedValue(25);
  mockDeparture.mockResolvedValue(null);
  mockEdit.mockResolvedValue(true);
});

it.each([endMs, 9254.478])(
  'sets End here to 9254.478 from an existing end of %d and records one edit',
  async (previousEnd) => {
    const gate = Promise.withResolvers<FollowSample[]>();
    mockTrack.mockReturnValue(gate.promise);
    // Also repairs a reopened draft whose earlier timing edits reached outside the saved path.
    const prior = { ...original, endMs: previousEnd };
    const editor = mount(prior);
    editor.trim('target', 'endMs', { ms: 9254.478 });
    expect(mockTrack).toHaveBeenCalledWith(
      'file:///baked.mp4',
      { startMs, endMs: 9254.478, referenceMs, x: ref.referenceX, y: ref.referenceY },
      expect.any(AbortSignal),
    );
    expect(mockEdit).not.toHaveBeenCalled();
    gate.resolve([held, next, lost]);
    await editor.waitForDetection();
    expect(mockEdit).toHaveBeenCalledTimes(1);
    const [draft, id, before, after, mode] = mockEdit.mock.calls[0];
    expect([draft, id, before, mode]).toEqual(['draft', 'cut', prior, 'edit']);
    expect(after).toMatchObject({
      ...original,
      endMs: 9254.478,
      follow: { ...ref, startMs, endMs: 9254.478 },
    });
    expect(followSamples(after!.follow!)).toEqual([held, next, lost]);
  },
);

it('retains sampled coverage for an immediate shorten and regrow inside the saved path', () => {
  const editor = mount({ ...original, startMs: referenceMs });
  editor.trim('target', 'startMs', { ms: startMs });
  editor.trim('target', 'endMs', { ms: referenceMs + 1 });
  expect(mockTrack).not.toHaveBeenCalled();
  expect(mockEdit.mock.calls.map(([, , , after]) => after?.follow)).toEqual([follow, follow]);
});

it('toggles loss visibility without retiming a legacy spotlight or running tracking', () => {
  // Older projects stored the full beat as the end even when the final samples were lost.
  const path = makeFollowTrack({ ...ref, startMs, endMs: 9000 }, [held, next, lost]);
  const saved = { ...original, endMs: 9000, follow: path };
  const editor = mount(saved);
  expect(editor.setKeepLoss(saved.id, false)).toBe(false);
  expect(editor.setKeepLoss(saved.id, true)).toBe(true);
  expect(editor.setKeepLoss(saved.id, true)).toBe(false);
  expect(editor.setKeepLoss(saved.id, false)).toBe(true);
  const kept = { ...saved, keepLoss: true };
  expect(mockEdit.mock.calls.map(([, , before, after, mode]) => [before, after, mode])).toEqual([
    [saved, kept, 'edit'],
    [kept, { ...saved, keepLoss: false }, 'edit'],
  ]);
  expect(mount({ ...original, follow: undefined }).setKeepLoss(original.id, true)).toBe(false);
  expect(mockEdit).toHaveBeenCalledTimes(2);
  expect(mockTrack).not.toHaveBeenCalled();
});

it.each([
  {
    referenceMs: 5000,
    side: 'endMs' as const,
    edge: 6000,
    scan: [5000, 6000],
    keep: [startMs, 6000],
  },
  {
    referenceMs: 6300,
    side: 'startMs' as const,
    edge: 5500,
    scan: [5500, 6301],
    keep: [5500, endMs],
  },
])(
  'uses an external split reference at $referenceMs and saves the held frame at the new cut',
  async (c) => {
    const split = { ...original, follow: { ...follow, referenceMs: c.referenceMs } };
    const rows: FollowSample[] = [
      [5000, 0.1, 0.2, 1, true],
      [5480, 0.12, 0.25, 1, true],
      held,
      next,
      [6300, 0.27, 0.63, 1, true],
    ];
    mockTrack.mockResolvedValue(
      rows.filter(([ms], i) => ms < c.scan[1] && (ms >= c.scan[0] || rows[i + 1]?.[0] > c.scan[0])),
    );
    const editor = mount(split);
    editor.trim('target', c.side, { ms: c.edge });
    await editor.waitForDetection();
    expect(mockTrack.mock.calls[0][1]).toEqual({
      x: ref.referenceX,
      y: ref.referenceY,
      referenceMs: c.referenceMs,
      startMs: c.scan[0],
      endMs: c.scan[1],
    });
    const path = mockEdit.mock.calls[0][3]!.follow!;
    expect([path.startMs, path.endMs, path.referenceMs]).toEqual([...c.keep, c.referenceMs]);
    expect(followSamples(path)).toEqual(c.edge === 6000 ? [held, next] : [rows[1], held]);
  },
);

it('preserves the previous timing and path when tracking is cancelled or fails', async () => {
  const editor = mount();
  const gate = Promise.withResolvers<FollowSample[]>();
  mockTrack.mockReturnValueOnce(gate.promise);
  editor.trim('target', 'endMs', { ms: 9254.478 });
  editor.cancelTracking();
  expect(mockTrack.mock.calls[0][2].aborted).toBe(true);
  gate.resolve([held, next]);
  await editor.waitForDetection();
  expect(mockEdit).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();

  mockTrack.mockRejectedValueOnce(new Error('Source unavailable'));
  editor.trim('target', 'endMs', { ms: 9254.478 });
  await editor.waitForDetection();
  expect(mockEdit).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'Source unavailable' }),
  );
});

const canvasAspect = 9 / 16;
const staticMark: CalloutData = {
  id: 'target',
  type: 'arrow',
  sourceLineage: 'source',
  x: 0.2,
  y: 0.3,
  startMs: 5800,
  endMs: 5860,
};

function trimmedBeat(): CalloutAnchor {
  const edit = {
    startMs: 5000,
    endMs: 9000,
    speed: 2,
    rotation: 0,
    flipped: false,
    muted: false,
    crop: null,
  };
  mockRow.editedFilename = null;
  mockRow.editState = JSON.stringify(edit);
  return {
    clip: {
      id: mockRow.id,
      sourceKey: renderKey(mockRow),
      uri: 'file:///original.mp4',
      sourceMs: 10000,
      edit,
      editKey: mockRow.editState,
      canReset: true,
      editable: true,
      label: null,
      lengthMs: 2000,
      merge: { ...edit, crop: undefined, uri: 'file:///original.mp4' },
    },
    offsetMs: 400,
    beatMs: 2000,
  };
}

it('places a Spotlight through its first terminal lost PTS and retains analysis through the beat', async () => {
  const editor = mount(staticMark);
  const { clip } = trimmedBeat();
  const window = { clip, startMs: 5800, endMs: 9000, frameMs: 40 };
  const gate = Promise.withResolvers<FollowSample[]>();
  mockTrack.mockReturnValueOnce(gate.promise);
  expect(editor.placeSpotlight(window, 0.24, 0.36, canvasAspect)).toBe('edit-batch');
  await Promise.resolve();
  expect(mockDeparture).not.toHaveBeenCalled();
  expect(mockEdit).not.toHaveBeenCalled();
  expect(mockTrack).toHaveBeenCalledWith(
    clip.uri,
    { startMs: 5800, endMs: 9000, referenceMs: 5800, x: 0.24, y: 0.36 },
    expect.any(AbortSignal),
  );
  gate.resolve([
    [5800, 0.24, 0.36, 1, true],
    [6000, 0.3, 0.4, 1, true],
    [8000.375, 0.3, 0.4, 0, false],
  ]);
  await editor.waitForDetection();
  expect(mockEdit).toHaveBeenCalledTimes(1);
  const [, , before, after, mode, , guard, source] = mockEdit.mock.calls[0];
  expect(before).toBeNull();
  expect(mode).toBe('edit'); // complete placement, never eligible for a later departure refinement
  expect(source).toBe(clip.sourceKey);
  expect(typeof guard).toBe('function');
  expect(after).toMatchObject({
    id: 'edit-batch',
    type: 'arrow',
    x: 0.24,
    y: 0.36,
    startMs: 5800,
    endMs: 8000.375,
    endMode: 'automatic',
    follow: { startMs: 5800, endMs: 9000, referenceMs: 5800 },
  });
  expect(followSamples(after!.follow!).map((f) => f[4])).toEqual([true, true, false]);
});

it('stores a tap on stabilized video in original coordinates and projects its reference for an extension', async () => {
  const editor = mount(staticMark);
  const { clip } = trimmedBeat();
  const recipe = JSON.stringify(
    stabilizationGeometry(
      [
        { ms: 5700, x: 0.25, y: 0.25, w: 0.5 },
        { ms: 5850, x: 0, y: 0.25, w: 0.5 },
      ],
      1080,
      1920,
    ),
  );
  clip.stabilization = recipe;
  const window = { clip, startMs: 5800, endMs: 6000, frameMs: 40 };
  mockTrack.mockResolvedValue([
    [5800, 0.25, 0.5, 1, true],
    [5850, 0.75, 0.5, 1, true],
  ]);
  editor.placeSpotlight(window, 0.25, 0.5, canvasAspect);
  await editor.waitForDetection();
  expect(mockTrack.mock.calls[0][1]).toMatchObject({ x: 0.25, y: 0.5 });
  const saved = mockEdit.mock.calls[0][3]!;
  expect(saved.follow).toMatchObject({ referenceX: 0.375, referenceY: 0.5 });
  expect(followSamples(saved.follow!)).toEqual([[5800, 0.375, 0.5, 1, true]]);
  const reopened = mount(saved);
  mockRow.stabilization = recipe;
  reopened.trim(saved.id, 'endMs', { ms: 8000 });
  await reopened.waitForDetection();
  expect(mockTrack.mock.calls[1][1]).toMatchObject({ x: 0.25, y: 0.5, endMs: 8000 });
  expect(mockEdit.mock.calls[1][3]?.follow).toMatchObject({ referenceX: 0.375, referenceY: 0.5 });
});

it('never commits a new placement or replaces a saved follow if the target is never acquired', async () => {
  const editor = mount(original);
  const { clip } = trimmedBeat();
  const window = { clip, startMs, endMs: 9000, frameMs: 40 };
  mockTrack.mockResolvedValue([[5700, 0.24, 0.36, 0.15, false]]);
  editor.placeSpotlight(window, 0.24, 0.36, canvasAspect);
  await editor.waitForDetection();
  editor.follow(original.id, window, 0.24, 0.36, canvasAspect);
  await editor.waitForDetection();
  expect(mockToast).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('visible edge or pattern'),
    }),
  );
  expect(mockEdit).not.toHaveBeenCalled();
});

it('lets an unacquired tap stay fixed through the beat in one edit', async () => {
  const editor = mount();
  const { clip } = trimmedBeat();
  const window = { clip, startMs, endMs: 9000, frameMs: 40 };
  mockTrack.mockResolvedValue([[5700, 0.24, 0.36, 0, false]]);
  const id = editor.placeSpotlight(window, 0.24, 0.36, canvasAspect)!;
  expect(editor.keepPlacementFixed(id)).toBe(false);
  await editor.waitForDetection();
  expect(mockEdit).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
  expect(editor.keepPlacementFixed('another')).toBe(false);
  expect(editor.keepPlacementFixed(id)).toBe(true);
  expect(editor.keepPlacementFixed(id)).toBe(false);
  expect(mockEdit).toHaveBeenCalledTimes(1);
  const [, , before, after, mode, , , expectedSource] = mockEdit.mock.calls[0];
  expect([before, mode, expectedSource]).toEqual([null, 'edit', clip.sourceKey]);
  expect(after).toMatchObject({ id, type: 'arrow', x: 0.24, y: 0.36, startMs, endMs: 9000 });
  expect(after?.follow).toBeUndefined();
  expect(mockDeparture).not.toHaveBeenCalled();
});

it('discards the failed tap on retry and saves only the successfully acquired replacement', async () => {
  const editor = mount();
  const { clip } = trimmedBeat();
  const window = { clip, startMs, endMs: 9000, frameMs: 40 };
  mockTrack
    .mockResolvedValueOnce([[5700, 0.1, 0.4, 0, false]])
    .mockResolvedValueOnce([held, next, lost]);
  const id = editor.placeSpotlight(window, 0.1, 0.4, canvasAspect)!;
  await editor.waitForDetection();
  editor.cancelTracking();
  expect(editor.keepPlacementFixed(id)).toBe(false);
  expect(mockEdit).not.toHaveBeenCalled();
  editor.placeSpotlight(window, 0.27, 0.63, canvasAspect);
  await editor.waitForDetection();
  expect(mockEdit).toHaveBeenCalledTimes(1);
  expect(mockEdit.mock.calls[0][3]).toMatchObject({
    x: 0.27,
    y: 0.63,
    endMs: lost[0],
    follow: { endMs: 9000 },
  });
});

it('directly places a fixed spotlight without tracking or departure detection', () => {
  const editor = mount();
  const { clip } = trimmedBeat();
  const window = { clip, startMs, endMs: 9000, frameMs: 40 };
  expect(editor.placeFixed(window, 0.1, 0.4, canvasAspect)).toBe('edit-batch');
  expect(mockEdit.mock.calls[0][3]).toMatchObject({ x: 0.1, y: 0.4, startMs, endMs: 9000 });
  expect(mockEdit.mock.calls[0][3]?.follow).toBeUndefined();
  expect(mockEdit.mock.calls[0][7]).toBe(clip.sourceKey);
  expect(mockTrack).not.toHaveBeenCalled();
  expect(mockDeparture).not.toHaveBeenCalled();
});

it('cancels an uncommitted direct Spotlight without leaving a static placement', async () => {
  const editor = mount(staticMark);
  const { clip } = trimmedBeat();
  const gate = Promise.withResolvers<FollowSample[]>();
  mockTrack.mockReturnValueOnce(gate.promise);
  editor.placeSpotlight(
    { clip, startMs: 5800, endMs: 9000, frameMs: 40 },
    0.24,
    0.36,
    canvasAspect,
  );
  await Promise.resolve();
  editor.cancelTracking();
  gate.resolve([[5800, 0.24, 0.36, 1, true]]);
  await editor.waitForDetection();
  expect(mockTrack.mock.calls[0][2].aborted).toBe(true);
  expect(mockEdit).not.toHaveBeenCalled();
  expect(mockDeparture).not.toHaveBeenCalled();
});

it.each([
  ['new automatic', 'automatic', false, false, 9000],
  ['new manual', 'manual', false, false, 5860],
  ['old automatic with retained creation', undefined, true, false, 9000],
  ['old manual with retained trim', undefined, true, true, 5860],
  ['old end without retained provenance', undefined, false, false, 5860],
] satisfies [string, CalloutData['endMode'], boolean, boolean, number][])(
  'follows a saved mark on its first visible source frame: %s',
  async (_, endMode, created, trimmed, end) => {
    const mark = { ...staticMark, endMode };
    const editor = mount(mark);
    const where = trimmedBeat();
    if (created)
      mockPast.push({ kind: 'callout', clipId: mockRow.id, index: 0, before: null, after: mark });
    if (trimmed)
      mockPast.push({
        kind: 'callout',
        clipId: mockRow.id,
        index: 0,
        before: { ...mark, endMs: 5900 },
        after: mark,
      });
    mockTrack.mockResolvedValue([
      [5800, mark.x, mark.y, 1, true],
      [5840, mark.x, mark.y, 0, false],
    ]);
    expect(editor.followMarked(mark.id, where, canvasAspect)).toBe(true);
    await editor.waitForDetection();
    expect(mockLoadRate).toHaveBeenCalledTimes(1);
    expect(mockTrack.mock.calls[0][1]).toEqual({
      startMs: 5800,
      endMs: end,
      referenceMs: 5800,
      x: mark.x,
      y: mark.y,
    });
    const before = mockEdit.mock.calls[0][2],
      after = mockEdit.mock.calls[0][3];
    expect(before).toEqual(mark);
    expect(after).toMatchObject({
      x: mark.x,
      y: mark.y,
      frameMs: 40,
      endMs: end === 9000 ? 5840 : end,
      endMode: end === 9000 ? 'automatic' : 'manual',
      follow: { endMs: end },
    });
  },
);

it('sets explicit end provenance even when the designer chooses the detected end again', () => {
  const editor = mount({ ...staticMark, endMode: 'automatic' });
  editor.trim(staticMark.id, 'endMs', { ms: staticMark.endMs });
  expect(mockEdit.mock.calls[0][3]).toMatchObject({ endMode: 'manual', endMs: staticMark.endMs });
});

it('retargets within the entire saved interval even if its old path ended early', async () => {
  const editor = mount({ ...original, startMs: 5701.389, endMs: 9254.478, endMode: 'automatic' });
  const { clip } = trimmedBeat();
  mockTrack.mockResolvedValue([held, next, lost]);
  editor.follow(
    original.id,
    { clip, startMs: 5720, endMs: 9000, frameMs: 40 },
    0.45,
    0.56,
    canvasAspect,
  );
  await editor.waitForDetection();
  expect(mockTrack.mock.calls[0][1]).toEqual({
    startMs: 5701.389,
    endMs: 9254.478,
    referenceMs: 5720,
    x: 0.45,
    y: 0.56,
  });
});

it('retargets beyond the saved detected end, keeping a new reacquisition and dropping the later tail', async () => {
  const full = makeFollowTrack({ ...ref, startMs, endMs: 9000 }, [held, next, lost]);
  const placed = { ...original, endMs: lost[0], endMode: 'automatic' as const, follow: full };
  const editor = mount(placed);
  const { clip } = trimmedBeat();
  mockTrack.mockResolvedValue([
    held,
    next,
    lost,
    [7840, 0.45, 0.56, 1, true],
    [8077.5, 0.45, 0.56, 0.1, false],
  ]);
  editor.follow(
    placed.id,
    { clip, startMs: 7840, endMs: 9000, frameMs: 40 },
    0.45,
    0.56,
    canvasAspect,
  );
  await editor.waitForDetection();
  expect(mockTrack.mock.calls[0][1]).toMatchObject({ referenceMs: 7840, endMs: 9000 });
  expect(mockEdit.mock.calls[0][2]).toEqual(placed);
  expect(mockEdit.mock.calls[0][3]).toMatchObject({ endMs: 8077.5, follow: { endMs: 9000 } });
});

it('keeps the detected end when stopping follow and preserves explicit End here within saved analysis', () => {
  const full = makeFollowTrack({ ...ref, startMs, endMs: 9000 }, [held, next, lost]);
  const legacy = { ...original, endMs: 9000, follow: full };
  const editor = mount(legacy);
  editor.freeze(legacy.id, 0.31, 0.55);
  expect(mockEdit.mock.calls[0][3]).toEqual({
    ...legacy,
    x: 0.31,
    y: 0.55,
    endMs: 6180,
    endMode: 'automatic',
    follow: undefined,
  });
  const placed = { ...legacy, endMs: 6180, endMode: 'automatic' as const };
  mount(placed).trim(placed.id, 'endMs', { ms: 8900 });
  expect(mockTrack).not.toHaveBeenCalled();
  expect(mockEdit.mock.calls[1][3]).toEqual({ ...placed, endMode: 'manual', endMs: 8900 });
});

it('tracks a tap on a narrated hold using its last real source picture', async () => {
  const editor = mount(staticMark);
  const { clip } = trimmedBeat();
  const heldFrame: FollowSample = [8960, 0.24, 0.36, 1, true];
  mockTrack.mockResolvedValue([heldFrame]);
  editor.placeSpotlight(
    { clip, startMs: 9500, endMs: 11000, frameMs: 40, holdAtMs: 9000 },
    0.24,
    0.36,
    canvasAspect,
  );
  await editor.waitForDetection();
  expect(mockTrack.mock.calls[0][1]).toMatchObject({
    startMs: 8999.999,
    referenceMs: 8999.999,
    endMs: 9000,
  });
  const after = mockEdit.mock.calls[0][3]!;
  expect(after).toMatchObject({
    startMs: 9500,
    endMs: 11000,
    holdAtMs: 9000,
    follow: { startMs: 9500, endMs: 11000, referenceMs: 8960 },
  });
  expect(followSamples(after.follow!)).toEqual([heldFrame]);
});

it.each([
  { locked: true, expectedEnd: 11000 },
  { locked: false, expectedEnd: 8960 },
])(
  'uses the final source lock ($locked) for the spotlight end on a narrated hold',
  async ({ locked, expectedEnd }) => {
    const editor = mount(staticMark);
    const { clip } = trimmedBeat();
    mockTrack.mockResolvedValue([
      [5800, 0.24, 0.36, 1, true],
      [8960, 0.3, 0.4, locked ? 0.8 : 0, locked],
    ]);
    editor.placeSpotlight(
      { clip, startMs: 5800, endMs: 11000, frameMs: 40, holdAtMs: 9000 },
      0.24,
      0.36,
      canvasAspect,
    );
    await editor.waitForDetection();
    expect(mockTrack.mock.calls[0][1]).toMatchObject({ startMs: 5800, endMs: 9000 });
    expect(mockEdit.mock.calls[0][3]).toMatchObject({
      endMs: expectedEnd,
      holdAtMs: 9000,
      follow: { endMs: 11000 },
    });
  },
);
