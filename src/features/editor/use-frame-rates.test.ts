import { expect, it, jest } from '@jest/globals';

import { hasSourceAudio, loadFrameRate, loadVideoFormat, videoFormatFor } from './use-frame-rates';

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
