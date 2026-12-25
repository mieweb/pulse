import { expect, it } from '@jest/globals';

import { threadEntries } from './thread-entries';

const beats = [
  { title: 'One', startMs: 0 },
  { title: 'Two', startMs: 4_000 },
];
const drafts = [
  { id: 'local', name: 'My draft', atMs: 4_000 },
  { id: 'sent', name: 'My reply', atMs: 2_000, publishedArtifactId: 'video' },
];

it('interleaves beats and replies at the original playhead, preferring a playable published copy', () => {
  const entries = threadEntries(
    beats,
    drafts,
    {
      replies: [
        { artifactId: 'later', atMs: 7_000, url: 'https://example.org/later?token=private' },
        { artifactId: 'video', atMs: 2_000, url: 'https://example.org/video?token=private' },
        { artifactId: 'video', atMs: 2_000, url: 'https://example.org/video?token=duplicate' },
      ],
    },
    6_500,
  );
  expect(entries).toMatchObject([
    { beat: 0 },
    { artifactId: 'video', sharedIndex: 1, startMs: 2_000 },
    { beat: 1 },
    { draftId: 'local', title: 'My draft' },
    { artifactId: 'later', sharedIndex: 0, startMs: 6_500 },
  ]);
  expect(JSON.stringify(entries)).not.toContain('token');
});

it('keeps drafts playable if a thread is unavailable or the published copy has not loaded', () => {
  const entries = threadEntries([], drafts, null, 8_000);
  expect(entries).toEqual([
    { draftId: 'sent', title: 'My reply', startMs: 2_000 },
    { draftId: 'local', title: 'My draft', startMs: 4_000 },
  ]);
  expect(threadEntries([], drafts, { replies: [], nextBefore: 42 }, 8_000)).toEqual(entries);
});
