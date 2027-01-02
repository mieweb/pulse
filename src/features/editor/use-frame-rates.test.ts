import { expect, it, jest } from '@jest/globals';

import { sourceAtTime } from '@/utils/segment-window';
import { frameRateSnapshot, hasFrameRate } from '@/utils/video-frame-rates';
import {
  hasSourceAudio,
  loadFrameRate,
  loadPictureFrameMs,
  loadVideoFormat,
  videoFormatFor,
} from './use-frame-rates';

type Probe = (uri: string) => Promise<{ video: { fps: number }; audio?: { codec: string } }>;
const mockProbe = jest.fn<Probe>();
jest.mock('@mieweb/pulse-editor', () => ({ probe: (uri: string) => mockProbe(uri) }), {
  virtual: true,
});

it('shares the video probe and only reports missing audio after it succeeds', async () => {
  const uri = 'file:///no-mic.mp4';
  mockProbe.mockClear().mockResolvedValueOnce({ video: { fps: 24 } });
  const pending = loadFrameRate(uri);
  expect(hasSourceAudio(uri)).toBeUndefined();
  await loadVideoFormat(uri);
  expect(await pending).toBe(24);
  expect(videoFormatFor(uri)?.fps).toBe(24);
  expect(hasSourceAudio(uri)).toBe(false);
  expect(mockProbe).toHaveBeenCalledTimes(1);
});

it('refreshes an editor snapshot only when a shared source probe adds a rate', async () => {
  const uri = 'file:///shared-clock.mp4';
  const before = frameRateSnapshot();
  mockProbe.mockResolvedValueOnce({ video: { fps: 25 } });
  const pending = loadFrameRate(uri);
  expect(hasFrameRate(uri)).toBe(false);
  await pending;
  expect(hasFrameRate(uri)).toBe(true);
  expect(before.has(uri)).toBe(false);
  const after = frameRateSnapshot(before);
  expect(after.get(uri)).toBe(25);
  expect(frameRateSnapshot(after)).toBe(after);
});

it('reports an audio track even if the frame rate is unknown and no waveform is available', async () => {
  const uri = 'file:///quiet.mp4';
  mockProbe.mockResolvedValueOnce({ video: { fps: -1 }, audio: { codec: 'aac' } });
  expect(await loadFrameRate(uri)).toBe(30);
  expect(hasSourceAudio(uri)).toBe(true);
});

it('keeps audio unknown when the frame rate falls back after a failed probe', async () => {
  const uri = 'file:///unreadable.mp4';
  mockProbe.mockRejectedValueOnce(new Error('Read failed'));
  expect(await loadFrameRate(uri)).toBe(30);
  expect(hasSourceAudio(uri)).toBeUndefined();
});

it('waits for the timeline probe on a fast title-card tap and fills only missing rates', async () => {
  const uri = 'file:///trimmed.mp4';
  const clips = [{ uri }, { uri: 'file:///known.mp4' }, { uri }, { uri: 'file:///next.mp4' }];
  const frameMs = [NaN, 1000 / 24, NaN, NaN];
  const pending = Promise.withResolvers<Awaited<ReturnType<Probe>>>();
  mockProbe
    .mockClear()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ video: { fps: 60 } });
  const timeline = loadFrameRate(uri);
  const saving = loadPictureFrameMs(clips, frameMs);
  expect(mockProbe.mock.calls).toEqual([[uri]]);
  pending.resolve({ video: { fps: 30 } });
  const ready = await saving;
  expect(await timeline).toBe(30);
  expect(mockProbe.mock.calls).toEqual([[uri], [clips[3].uri]]);
  expect(ready).toEqual([1000 / 30, 1000 / 24, 1000 / 30, 1000 / 60]);
  expect(frameMs[0]).toBeNaN();
  expect(sourceAtTime({ startMs: 110, speed: 1 }, 0, 999.8, ready[0])).toBeCloseTo(1099.8);
});

it('uses the same fallback as the timeline when a pending source probe fails', async () => {
  const uri = 'file:///failed-title-card.mp4';
  mockProbe.mockClear().mockRejectedValueOnce(new Error('Read failed'));
  const timeline = loadFrameRate(uri);
  await expect(loadPictureFrameMs([{ uri }], [NaN])).resolves.toEqual([1000 / 30]);
  expect(await timeline).toBe(30);
  expect(mockProbe).toHaveBeenCalledTimes(1);
});

it('rejects a non-finite frame duration before it can be saved', async () => {
  mockProbe.mockResolvedValueOnce({ video: { fps: Number.MIN_VALUE } });
  await expect(loadPictureFrameMs([{ uri: 'file:///invalid-rate.mp4' }], [0])).rejects.toThrow(
    'frame rate',
  );
});
