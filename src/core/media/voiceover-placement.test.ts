import { describe, expect, it } from '@jest/globals';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { segmentDefaults, splitSegmentAt } from '@/utils/segment-window';

import {
  captureVoiceoverAnchor,
  stillVoiceoverAnchor,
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
      expect(placeVoiceoverTakes([row], [left, right])[0].parts).toEqual(before);
      expect(placeVoiceoverTakes([row], [right])[0].parts).toEqual([
        part(0, 1500 / speed, Math.min(6000, 6000 / speed)),
      ]);
      const child = take(1000, 1000);
      child.pictureAnchor = captureVoiceoverAnchor(child, [retimed]);
      expect(correctionSourceCut(row, child)).toBe(1000);
      expect(placeVoiceoverTakes([{ ...row, trimEndMs: 1000 }], [retimed])[0].parts).toEqual([
        part(0, 0, 1000),
      ]);
    },
  );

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
