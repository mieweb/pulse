import { expect, it } from '@jest/globals';
import { parse } from 'yaml';
import type { ReferenceTrackingFrame } from '../../../modules/pulse-callout-detector';
import { beatYaml } from './beat-yaml';
import { readTrackingStamp, trackingStamp } from '../editor/stabilization-stamp';

it('round trips frame measurements and named matcher references through a Pulse export', () => {
  const frame: ReferenceTrackingFrame = [33, 0.3, 0.4, 0.85, true];
  frame.recentReference = { ms: 0, x: 0.29, y: 0.4 };
  frame.motion = { dx: 0.01, dy: 0, roll: 0.02, scale: 1 };
  const crop = { ms: 33, x: 0, y: 0, w: 0.9, h: 0.9, locked: true, angle: 0.02 };
  const stamp = trackingStamp(
    { frames: [frame], tracks: [[frame]], crops: [crop], bins: [0.85] },
    true,
  );
  const yaml = beatYaml(
    [{ id: 'beat', order: 0, stabilization: JSON.stringify({ trackingDetails: stamp }) }],
    [],
  );
  const restored = readTrackingStamp(parse(yaml).beats[0].stabilization.trackingDetails);
  expect(restored?.tracks[0][0]).toEqual(frame);
  expect(restored?.crops?.[0]).toEqual(crop);
  expect(readTrackingStamp({ ...stamp, crops: null })?.crops).toBeNull();
  expect(readTrackingStamp({ ...stamp, recalculated: false, crops: null })).toBeNull();
  expect(restored?.bins).toEqual([0.85]);
  expect(readTrackingStamp(undefined)).toBeNull();
  expect(readTrackingStamp({ ...stamp, crops: [] })).toBeNull();
});
