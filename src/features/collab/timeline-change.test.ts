import { expect, it } from '@jest/globals';
import { parse, stringify } from 'yaml';

import { includeChangeAssets, type BeatMetadata, type ProjectMetadata } from './editor-metadata';
import type { EditorRevision } from './replica';
import {
  rewindTimeline,
  timelineChange,
  validateTimelineChange,
  type TimelineChange,
} from './timeline-change';

const asset = (letter: string) => letter.repeat(64) + '.mp4';
const words = [{ text: 'Interview', t0: 50, t1: 100 }];
const metadata: BeatMetadata = {
  addedAt: 1,
  label: null,
  voiceoverLineage: null,
  edit: null,
  hold: null,
  bakedFrom: null,
  stillImage: null,
  stabilization: null,
  stabilizationSource: null,
  spotlights: null,
  captionEdit: null,
  transcripts: [{ model: 'model', status: 'done', createdAt: 2, words }],
};
const project: ProjectMetadata = {
  description: null,
  descriptionGenerated: false,
  isSummary: false,
  summaryCutoffAt: null,
  captionY: null,
  burnCaptions: false,
  sourceAudioMuted: false,
  voiceoverMuted: false,
  captionsOff: false,
  lastClipNumber: 3,
  createdAt: 1,
  voiceovers: [
    {
      id: 'narration',
      name: null,
      sequence: 1,
      assetId: asset('e'),
      startMs: 50,
      recordStartMs: null,
      durationMs: 500,
      trimStartMs: 0,
      trimEndMs: 500,
      playbackRate: 1,
      pictureAnchor: null,
      createdAt: 5,
      transcriptModel: 'model',
      transcriptStatus: 'done',
      transcriptWords: words,
      captionEdit: null,
      replacedSequence: null,
      replacedTrimEndMs: null,
    },
  ],
  merged: null,
};
const beat = (id: string) => ({
  id,
  title: id,
  caption: '',
  startMs: 0,
  endMs: 1000,
  sourceDurationMs: 1000,
  assetId: asset(id),
  editor: JSON.stringify(metadata),
});
const before: EditorRevision = {
  id: 'pulse',
  title: 'Original',
  editor: JSON.stringify(project),
  beats: ['a', 'b', 'c'].map(beat),
};

it('saves only the prior changed fields and preserves older transcript signatures on rewind', () => {
  const [a, b, c] = before.beats;
  const transform = { speed: 1.5, flipped: false, rotation: 0, muted: false, crop: null };
  const after = {
    ...before,
    editor: JSON.stringify({ ...project, captionsOff: true }),
    beats: [a, { ...b, editor: JSON.stringify({ ...metadata, edit: transform }) }, c],
  };
  const change = timelineChange(before, after)!;
  expect(change).toEqual({
    editor: { captionsOff: false },
    beats: [{ id: 'b', editor: { edit: null } }],
  });
  expect(rewindTimeline(after, parse(stringify(change)))).toEqual(before);
  expect(timelineChange(before, before)).toBeUndefined();
  const append = { ...before, beats: [a, b, c, beat('d')] };
  expect(timelineChange(before, append)).toEqual({ remove: ['d'] });
});

it('rewinds setting and clearing a card without changing an older project stamp', () => {
  const titleCard = JSON.stringify({ kind: 'frame', lineage: 'a', sourceMs: 550 });
  const after = { ...before, editor: JSON.stringify({ ...project, titleCard }) };
  const change = timelineChange(before, after)!;
  expect(change).toEqual({ editor: { titleCard: null } });
  expect(rewindTimeline(after, change)).toEqual(before);
  expect(rewindTimeline(before, timelineChange(after, before)!)).toEqual(after);
  // Shared editor metadata can have a different field order from the local working document.
  const shared = { ...after, editor: JSON.stringify({ titleCard, ...project }) };
  expect(rewindTimeline(before, timelineChange(shared, before)!)).toEqual(shared);
});

it('reverses a compound edit and retains all replaced recordings and narration', () => {
  const [a, , c] = before.beats;
  const after = {
    ...before,
    title: 'Revised',
    editor: JSON.stringify({ ...project, voiceovers: [] }),
    beats: [
      { ...c, assetId: asset('f'), editor: JSON.stringify({ ...metadata, transcripts: [] }) },
      beat('d'),
      { ...a, title: 'A', startMs: 10, endMs: 250, caption: 'Reworded' },
    ],
  };
  const change = parse(stringify(timelineChange(before, after)!));
  expect(rewindTimeline(after, change)).toEqual(before);
  const ids = new Set<string>();
  includeChangeAssets(ids, change);
  expect(ids).toEqual(new Set(['b', 'c', 'e'].map(asset)));
});

it('rejects untrusted fields, invalid paths, overlapping changes and impossible cuts', () => {
  for (const change of [
    { editor: { token: 'secret' } },
    { beats: [{ id: 'a', originalFilename: 'private.mov' }] },
    { beats: [{ id: 'a', editor: { stillImage: '../secret.jpg' } }] },
    { beats: [{ id: 'a', assetId: '../../clip.mov' }] },
    { beats: [{ id: 'a', title: 'other' }], remove: ['a'] },
    { order: ['a', 'a'] },
  ])
    expect(() => validateTimelineChange(change as TimelineChange)).toThrow();
  expect(() => rewindTimeline(before, { order: ['a', 'b', 'unknown'] })).toThrow();
  expect(() => rewindTimeline(before, { beats: [{ id: 'a', startMs: 2000 }] })).toThrow();
});

it('rewinds an explicit hook and its provenance without adding either to earlier cuts', () => {
  const after = {
    ...before,
    editor: JSON.stringify({ ...project, tutorFormat: 'stand-up' }),
    beats: before.beats.map((beat, index) =>
      index
        ? beat
        : {
            ...beat,
            editor: JSON.stringify({
              ...metadata,
              isHook: true,
              source: { draftId: 'pr', segmentId: 'demo' },
            }),
          },
    ),
  };
  expect(rewindTimeline(after, timelineChange(before, after)!)).toEqual(before);
  expect(rewindTimeline(before, timelineChange(after, before)!)).toEqual(after);
});
