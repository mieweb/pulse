import { describe, expect, it } from '@jest/globals';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { segmentDefaults, splitSegmentAt } from '@/utils/segment-window';

import {
  captureVoiceoverAnchor,
  narrationHoldFrames,
  voiceoverHoldCuts,
  replayVoiceoverHoldCuts,
  stillVoiceoverAnchor,
  videoVoiceoverAnchor,
  correctionSourceCut,
  EMPTY_VOICEOVER_ANCHOR,
  placeVoiceoverTakes,
  recordedPictureLayout,
  validVoiceoverAnchor,
} from './voiceover-placement';
import { voiceoverSignature } from './merge-signature';

function beat(id: string, durationMs: number): Segment {
  return {
    id,
    durationMs,
    originalFilename: id,
    editState: null,
    editedFilename: null,
    voiceoverLineage: null,
  } as Segment;
}
const first = beat('first', 4000);
const second = beat('second', 8000);
const atSpeed = (clip: Segment, speed: number) => ({
  ...clip,
  editState: JSON.stringify({ ...segmentDefaults(clip), speed }),
});
function take(
  startMs: number,
  durationMs: number,
  overrides: Partial<VoiceoverTake> = {},
): VoiceoverTake {
  const row = {
    id: 'voice',
    sequence: 1,
    filename: 'voice.caf',
    startMs,
    recordStartMs: startMs,
    durationMs,
    trimStartMs: 0,
    trimEndMs: durationMs,
    playbackRate: 1,
    ...overrides,
  } as VoiceoverTake;
  return { ...row, pictureAnchor: captureVoiceoverAnchor(row, [first, second]) };
}
const part = (startMs: number, trimStartMs: number, trimEndMs: number, playbackRate = 1) => ({
  startMs,
  trimStartMs,
  trimEndMs,
  playbackRate,
});
it('counts only retained samples inside each recorded freeze, including fitted and copied rates', () => {
  const shots = [
    { ...beat('a', 3000), holdEndMs: 4000 },
    { ...beat('b', 1000), holdEndMs: 3000 },
  ];
  const recording = { ...take(4000, 9000), trimStartMs: 200, trimEndMs: 7200, playbackRate: 1.25 };
  const pictureAnchor = captureVoiceoverAnchor(recording, shots, undefined, 1);
  const frozen = (lineage: string, outMs: number, holdMs: number) => ({
    lineage,
    outMs,
    holdMs,
    owner: false,
  });
  const firstHold = frozen('a', 3000, 4000);
  // The 7 s retained source lasts 5.6 s. It ends 1.6 s inside the second frozen frame.
  expect(narrationHoldFrames({ ...recording, pictureAnchor })).toEqual([
    firstHold,
    frozen('b', 1000, 1600),
  ]);
  const copied = captureVoiceoverAnchor(recording, shots, undefined, 2);
  expect(narrationHoldFrames({ ...recording, pictureAnchor: copied })).toEqual([
    frozen('a', 3000, 3800),
  ]);
  const cuts = voiceoverHoldCuts(pictureAnchor!, new Map([['b', [{ outMs: 1000, holdMs: 500 }]]]));
  const limited = replayVoiceoverHoldCuts(pictureAnchor, cuts, false);
  expect(narrationHoldFrames({ ...recording, pictureAnchor: limited })).toEqual([
    firstHold,
    frozen('b', 1000, 500),
  ]);
  // The anchor includes the whole first shot. The audible mic samples stop exactly at its cut.
  expect(
    narrationHoldFrames({ ...recording, pictureAnchor, startMs: 2000, trimEndMs: 1450 }),
  ).toEqual([]);
});

it('retains measured neighboring picture lengths after a still grows', () => {
  const shots = [beat('opening', 1300), beat('still', 3000), beat('closing', 1510)];
  const picture = [shots[0], { ...shots[1], durationMs: 7000 }, shots[2]];
  const narrated = {
    ...take(1333, 7000),
    pictureAnchor: stillVoiceoverAnchor(picture[1], 1333, shots, {
      starts: [0, 1333, 4333],
      totalMs: 5833,
    }),
  };
  expect(recordedPictureLayout([narrated], picture)).toEqual({
    starts: [0, 1333, 8333],
    totalMs: 9833,
  });
  expect(placeVoiceoverTakes([narrated], picture)[0].parts[0].startMs).toBe(1333);
});

describe('narration tied to picture', () => {
  it('follows its beat when an earlier beat is removed, trimmed, sped up, or reordered', () => {
    const row = take(5000, 2000);
    const parts = (clips: Segment[]) => placeVoiceoverTakes([row], clips)[0].parts;
    expect(parts([second])).toEqual([part(1000, 0, 2000)]);
    const { left } = splitSegmentAt(first, 3000, 'first-tail');
    expect(parts([left, second])).toEqual([part(4000, 0, 2000)]);
    const faster = { ...first, editState: JSON.stringify({ ...segmentDefaults(first), speed: 2 }) };
    expect(parts([faster, second])).toEqual([part(3000, 0, 2000)]);
    expect(parts([second, first])).toEqual([part(1000, 0, 2000)]);
    expect(parts([first, second])).toEqual([part(5000, 0, 2000)]);
    expect(placeVoiceoverTakes([row], [first])).toEqual([]);
    expect(placeVoiceoverTakes([row], [{ ...second, id: 'independent copy' }])).toEqual([]);
  });
  it('retains both source windows when a cut passes through a fitted take', () => {
    const row = take(3000, 5000, { playbackRate: 1.25 });
    const { right } = splitSegmentAt(second, 1000, 'second-tail');
    const p = placeVoiceoverTakes([row], [first, right]);
    expect(p[0].parts).toEqual([part(3000, 0, 1250, 1.25), part(4000, 2500, 5000, 1.25)]);
    // Undo rejoins the same recording without duplicate inserts at an intact beat boundary.
    expect(placeVoiceoverTakes([row], [first, second])[0].parts).toEqual([
      part(3000, 0, 5000, 1.25),
    ]);
    const mix = { sourceMuted: false, voiceoverMuted: false, takes: p };
    expect(voiceoverSignature(mix)).not.toBe(voiceoverSignature({ ...mix, takes: [row] }));
  });
  it('uses the current source window after a split, without replaying a duplicated clip', () => {
    const row = take(6000, 2000);
    const { left, right } = splitSegmentAt(second, 1000, 'split');
    expect(placeVoiceoverTakes([row], [first, left, right])[0].parts).toEqual([
      part(6000, 0, 2000),
    ]);
    expect(placeVoiceoverTakes([row], [first, right])[0].parts).toEqual([part(5000, 0, 2000)]);
  });
  it('maps correction presses across picture edits and preserves an original trim-in', () => {
    const parent = take(5000, 2000, { trimStartMs: 100, recordStartMs: 4990, playbackRate: 1.25 });
    const child = take(1510, 300, { recordStartMs: 1500 });
    child.pictureAnchor = captureVoiceoverAnchor(child, [second]);
    expect(correctionSourceCut(parent, child)).toBe(725);
    child.pictureAnchor = captureVoiceoverAnchor(child, [first]);
    expect(correctionSourceCut(parent, child)).toBeNull();
  });
  it('uses the measured length of preceding clips for headless export after reopening and edits', () => {
    const row = take(4960, 1000);
    const layout = { starts: [0, 3960], totalMs: 11960 };
    row.pictureAnchor = captureVoiceoverAnchor(row, [first, second], layout);
    const parts = (clips: Segment[]) => placeVoiceoverTakes([row], clips)[0].parts;
    expect(recordedPictureLayout([take(5000, 1000)], [first, second])).toBeUndefined();
    expect(recordedPictureLayout([row], [first, second])).toEqual(layout);
    expect(recordedPictureLayout([row], [second])).toBeUndefined();
    expect(parts([first, second])).toEqual(
      placeVoiceoverTakes([row], [first, second], layout)[0].parts,
    );
    expect(parts([beat('new', 1200), first, second])).toEqual([part(6160, 0, 1000)]);
    expect(parts([second])).toEqual([part(1000, 0, 1000)]);
    const { left } = splitSegmentAt(first, 1600, 'tail');
    expect(parts([left, second])).toEqual([part(2600, 0, 1000)]);
    expect(placeVoiceoverTakes([row], [first])).toEqual([]);
  });

  it.each([2, 0.5])(
    'keeps the same audio across a plain split and a cut at picture speed %s',
    (speed) => {
      const clip = beat('only', 6000);
      const row = take(0, 6000);
      row.pictureAnchor = captureVoiceoverAnchor(row, [clip]);
      const retimed = { ...clip, editState: JSON.stringify({ ...segmentDefaults(clip), speed }) };
      const { left, right } = splitSegmentAt(retimed, 1500, 'tail');
      const before = placeVoiceoverTakes([row], [retimed])[0].parts;
      expect(before).toEqual([part(0, 0, 6000, speed)]);
      expect(placeVoiceoverTakes([row], [left, right])[0].parts).toEqual(before);
      expect(placeVoiceoverTakes([row], [right])[0].parts).toEqual([part(0, 1500, 6000, speed)]);
      const child = take(1000, 1000);
      child.pictureAnchor = captureVoiceoverAnchor(child, [retimed]);
      expect(correctionSourceCut(row, child)).toBe(1000 * speed);
      expect(placeVoiceoverTakes([{ ...row, trimEndMs: 1000 }], [retimed])[0].parts).toEqual([
        part(0, 0, 1000, speed),
      ]);
    },
  );

  it('follows each beat independently and keeps every sample of a fitted take across both cuts', () => {
    const picture = [beat('a', 5000), beat('b', 4000), beat('c', 6000)];
    const row = take(2000, 10100, { trimStartMs: 100, playbackRate: 1.25 });
    row.pictureAnchor = captureVoiceoverAnchor(row, picture);
    const [a, b, c] = picture;
    const parts = (clips: Segment[]) => placeVoiceoverTakes([row], clips)[0].parts;
    expect(parts([a, atSpeed(b, 2), atSpeed(c, 0.5)])).toEqual([
      part(2000, 100, 3850, 1.25),
      part(5000, 3850, 8850, 2.5),
      part(7000, 8850, 10100, 0.625),
    ]);
    expect(parts([atSpeed(c, 0.5), a, atSpeed(b, 2)])).toEqual([
      part(0, 8850, 10100, 0.625),
      part(14000, 100, 3850, 1.25),
      part(17000, 3850, 8850, 2.5),
    ]);
    expect(parts(picture)).toEqual([part(2000, 100, 10100, 1.25)]);
  });

  it.each([
    [4, 0.25, 1, 1 / 16],
    [0.25, 4, 1.25, 20],
  ])(
    'uses the speed at recording (%s×) as the reference for an edit to %s×',
    (old, live, fit, rate) => {
      const clip = beat('video', 8000);
      const row = take(0, 1000, { playbackRate: fit });
      row.pictureAnchor = captureVoiceoverAnchor(row, [atSpeed(clip, old)]);
      expect(placeVoiceoverTakes([row], [atSpeed(clip, live)])[0].parts).toEqual([
        part(0, 0, 1000, rate),
      ]);
    },
  );

  it('plays the entire measured source interval in a rounded slot and lands on the following cut', () => {
    const clip = beat('variable-frame-video', 1001);
    const next = beat('following', 1000);
    const row = take(0, 5005);
    // The legacy anchor stores the measured source end separately from the authored end.
    row.pictureAnchor = captureVoiceoverAnchor(row, [atSpeed(clip, 0.25), next], {
      starts: [0, 4005],
      totalMs: 5005,
    });
    const picture = [atSpeed(clip, 4), next];
    const native = { starts: [0, 250], totalMs: 1250 };
    const expected = [part(0, 0, 4005, 4005 / 250), part(250, 4005, 5005)];
    expect(placeVoiceoverTakes([row], picture, native)[0].parts).toEqual(expected);
    expect(placeVoiceoverTakes([row], picture)[0].parts).toEqual(expected);
    expect(recordedPictureLayout([row], picture)).toEqual(native);
  });

  it('keeps every fitted sample when rounding a tiny video slot would exceed the renderer’s pitch range', () => {
    const clip = beat('short high-frame-rate video', 7.9);
    const row = take(0, 38.75, { playbackRate: 1.25 });
    row.pictureAnchor = captureVoiceoverAnchor(row, [atSpeed(clip, 0.25)], {
      starts: [0],
      totalMs: 31,
    });
    expect(
      placeVoiceoverTakes([row], [atSpeed(clip, 4)], { starts: [0], totalMs: 1 })[0].parts,
    ).toEqual([part(0, 0, 38.75, 20)]);
  });

  it('changes the moving portion of an extended video and keeps the held speech on its own clock', () => {
    const video = beat('video', 3000);
    const row = take(0, 7000);
    row.pictureAnchor = videoVoiceoverAnchor(row, video, [video, second]);
    const fast = { ...atSpeed(video, 2), holdEndMs: 4000 };
    expect(placeVoiceoverTakes([row], [fast, second])[0].parts).toEqual([
      part(0, 0, 3000, 2),
      part(1500, 3000, 7000),
    ]);
    const child = take(2000, 300);
    child.pictureAnchor = captureVoiceoverAnchor(child, [fast, second]);
    expect(correctionSourceCut(row, child)).toBe(3500);
  });

  it('restores fit independently of an edited copy’s existing picture speed across beats', () => {
    const picture = [beat('a', 2000), beat('b', 3000), beat('c', 4000)];
    const row = take(500, 4000, { playbackRate: 1.25 });
    row.pictureAnchor = captureVoiceoverAnchor(row, picture, undefined, 0.5);
    expect(validVoiceoverAnchor(row.pictureAnchor!)).toBe(true);
    expect(placeVoiceoverTakes([row], picture)[0].parts).toEqual([part(500, 0, 4000, 0.625)]);
    expect(placeVoiceoverTakes([{ ...row, playbackRate: 1 }], picture)[0].parts).toEqual([
      part(500, 0, 4000, 0.5),
    ]);
    const child = take(5500, 300);
    child.pictureAnchor = captureVoiceoverAnchor(child, picture);
    expect(correctionSourceCut(row, child)).toBe(3125);
    for (const pictureRate of [0, 33, 'bad'])
      expect(validVoiceoverAnchor(JSON.stringify({ version: 1, beats: [], pictureRate }))).toBe(
        false,
      );
  });

  it('locates corrections on both sides of a copied rate boundary inside one picture window', () => {
    const picture = [beat('copy', 2000)];
    const row = take(200, 1400);
    row.pictureAnchor = captureVoiceoverAnchor(row, picture, undefined, {
      pictureRate: 2,
      pictureRateChanges: [{ atMs: 600, rate: 0.5 }],
    });
    const saved = JSON.parse(row.pictureAnchor!);
    expect(saved.version).toBe(2);
    expect(validVoiceoverAnchor(row.pictureAnchor!)).toBe(true);
    expect(placeVoiceoverTakes([row], picture)[0].parts).toEqual([
      part(200, 0, 800, 2),
      part(600, 800, 1400, 0.5),
    ]);
    for (const [press, sample] of [
      [400, 400],
      [600, 800],
      [900, 950],
    ]) {
      const child = take(press, 300);
      child.pictureAnchor = captureVoiceoverAnchor(child, picture);
      expect(correctionSourceCut(row, child)).toBe(sample);
      expect(correctionSourceCut(row, { ...child, pictureAnchor: null })).toBe(sample);
    }
    for (const changes of [
      [],
      [{ atMs: 0, rate: 1 }],
      [{ atMs: 500, rate: 0 }],
      [
        { atMs: 600, rate: 1 },
        { atMs: 599, rate: 0.5 },
      ],
    ]) {
      expect(validVoiceoverAnchor(JSON.stringify({ ...saved, pictureRateChanges: changes }))).toBe(
        false,
      );
    }
    expect(validVoiceoverAnchor(JSON.stringify({ ...saved, version: 1 }))).toBe(false);
  });

  it('keeps an explicitly dormant legacy take silent when unrelated picture is added', () => {
    const dormant = { ...take(8000, 1000), pictureAnchor: EMPTY_VOICEOVER_ANCHOR };
    expect(validVoiceoverAnchor(EMPTY_VOICEOVER_ANCHOR)).toBe(true);
    expect(placeVoiceoverTakes([dormant], [beat('new', 16000)])).toEqual([]);
    expect(correctionSourceCut(dormant, take(8000, 1000))).toBeNull();
    expect(correctionSourceCut(take(8000, 1000), dormant)).toBeNull();
  });

  it('uses the recorded native beat clock and validates the saved attachment', () => {
    const row = take(5100, 2000);
    const layout = { starts: [0, 4100], totalMs: 12100 };
    row.pictureAnchor = captureVoiceoverAnchor(row, [first, second], layout);
    expect(placeVoiceoverTakes([row], [second])[0].parts).toEqual([part(1000, 0, 2000)]);
    expect(validVoiceoverAnchor(row.pictureAnchor!)).toBe(true);
    expect(validVoiceoverAnchor('{"version":1,"beats":[{}]}')).toBe(false);
  });
});
