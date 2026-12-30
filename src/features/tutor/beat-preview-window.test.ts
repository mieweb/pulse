import { expect, it } from '@jest/globals';

import { previewAudio, previewWindow } from './beat-preview-window';

const clip = {
  uri: 'file:///beat.mp4',
  startMs: 500,
  endMs: 8500,
  speed: 2,
  holdEndMs: 1000,
  rotation: 90,
  flipped: false,
  muted: true,
};

it('previews an excerpt within the edited window at the edited speed', () => {
  expect(previewWindow(clip, 500, 2000)).toEqual({
    ...clip,
    startMs: 1500,
    endMs: 4500,
    holdEndMs: 0,
  });
});

it('keeps only the selected part of a held ending and cannot reveal unused footage', () => {
  expect(previewWindow(clip)).toEqual(clip);
  expect(previewWindow(clip, 3000, 4500)).toMatchObject({
    startMs: 6500,
    endMs: 8500,
    holdEndMs: 500,
  });
  expect(previewWindow(clip, 0, 12000)).toEqual(clip);
  expect(previewWindow(clip, 4000, 5000)).toBeNull();
  expect(previewWindow(clip, 3000, 1000)).toBeNull();
});

it('limits variable-speed narration to the selected picture and keeps a late entrance', () => {
  const take = {
    uri: 'mic.caf',
    timelineStartMs: 1000,
    sourceStartMs: 200,
    sourceEndMs: 3200,
    playbackRate: 2,
  };
  expect(previewAudio([take], 1500, 2000)).toEqual([
    { ...take, timelineStartMs: 0, sourceStartMs: 1200, sourceEndMs: 2200 },
  ]);
  expect(previewAudio([take], 500, 3000)).toEqual([{ ...take, timelineStartMs: 500 }]);
  expect(previewAudio([take], 100, 1000)).toEqual([]);
  expect(previewAudio([take], 2500, 3000)).toEqual([]);
});
