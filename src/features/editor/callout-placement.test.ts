import { expect, it, jest } from '@jest/globals';

import { CalloutPlacement } from './callout-placement';
import type { EditorClip } from './use-editor-draft';

type Probe = (uri: string) => Promise<{ video: { fps: number } }>;
const mockProbe = jest.fn<Probe>();
jest.mock('@mieweb/pulse-editor', () => ({ probe: (uri: string) => mockProbe(uri) }), {
  virtual: true,
});

const first = { x: 0.2, y: 0.4 };
const second = { x: 0.8, y: 0.6 };

function start(file: string) {
  let resolve!: (result: { video: { fps: number } }) => void;
  const probe = new Promise<{ video: { fps: number } }>((done) => {
    resolve = done;
  });
  mockProbe.mockReturnValueOnce(probe);
  const showAim = jest.fn();
  const save = jest.fn();
  const session = new CalloutPlacement(showAim);
  const clip = { uri: file, sourceMs: 5000, edit: { startMs: 1015, speed: 1 } } as EditorClip;
  const anchor = { clip, offsetMs: 35, beatMs: 2000 };
  session.setAnchor(anchor);
  return { session, anchor, save, showAim, resolveProbe: () => resolve({ video: { fps: 30 } }) };
}

it('saves only the latest confirmed point when both confirmations await the same native probe', async () => {
  const uri = 'file:///second-confirmation.mp4';
  const { session, save, showAim, resolveProbe } = start(uri);
  const old = session.confirm(first, NaN, save);
  const latest = session.confirm(second, NaN, save);
  expect(mockProbe.mock.calls.filter(([file]) => file === uri)).toHaveLength(1);
  expect(showAim).toHaveBeenLastCalledWith(second);
  expect(save).not.toHaveBeenCalled();
  resolveProbe();
  await Promise.all([old, latest]);
  expect(save.mock.calls).toEqual([[expect.objectContaining({ startMs: 1035 }), second]]);
});

it('cancels all pending confirmations before the shared native probe returns', async () => {
  const { session, save, resolveProbe } = start('file:///cancel-placement.mp4');
  const old = session.confirm(first, NaN, save);
  const latest = session.confirm(second, NaN, save);
  session.setAnchor(null);
  resolveProbe();
  await Promise.all([old, latest]);
  expect(save).not.toHaveBeenCalled();
});

it('previewing a nudge invalidates the old confirmation until the new point is confirmed', async () => {
  const { session, save, showAim, resolveProbe } = start('file:///nudge-target.mp4');
  const old = session.confirm(first, NaN, save);
  session.changeAim(second);
  expect(showAim).toHaveBeenLastCalledWith(second);
  resolveProbe();
  await old;
  expect(save).not.toHaveBeenCalled();
  const latest = session.confirm(second, 1000 / 30, save);
  // A known rate commits in the button handler, without waiting on a new probe.
  expect(save.mock.calls).toEqual([[expect.objectContaining({ startMs: 1035 }), second]]);
  await latest;
});

it('commits an uninterrupted cold tap without asking for confirmation again', async () => {
  const { session, save, resolveProbe } = start('file:///one-tap.mp4');
  const placed = session.confirm(first, NaN, save);
  resolveProbe();
  await placed;
  expect(save.mock.calls).toEqual([[expect.objectContaining({ startMs: 1035 }), first]]);
});

it('uses the frame displayed at Follow target confirmation when the playhead has moved', async () => {
  const save = jest.fn();
  const session = new CalloutPlacement(jest.fn());
  const clip = {
    uri: 'file:///scrubbed.mp4',
    sourceMs: 3000,
    edit: { startMs: 0, speed: 1 },
  } as EditorClip;
  const anchor = { clip, offsetMs: 0, beatMs: 3000 };
  session.setAnchor(anchor);
  await session.confirm(first, 1000 / 30, save, { ...anchor, offsetMs: 1530 });
  expect(save.mock.calls).toEqual([[expect.objectContaining({ startMs: 1530 }), first]]);
});

it('changing movement mode during a cold tap discards its pending placement and keeps the anchor', async () => {
  const { session, anchor, save, resolveProbe } = start('file:///mode-switch.mp4');
  const stale = session.confirm(first, NaN, save);
  session.setAnchor(anchor);
  resolveProbe();
  await stale;
  expect(save).not.toHaveBeenCalled();
  await session.confirm(second, 1000 / 30, save);
  expect(save.mock.calls).toEqual([[expect.objectContaining({ startMs: 1035 }), second]]);
});
