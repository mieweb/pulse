import { expect, it } from '@jest/globals';

import { applyReplyPage, threadEntries } from './thread-entries';

const beats = [
  { title: 'One', startMs: 0 },
  { title: 'Two', startMs: 4_000 },
];
const drafts = [
  { id: 'local', name: 'My draft', atMs: 4_000 },
  { id: 'sent', name: 'My reply', atMs: 2_000, publishedArtifactId: 'video' },
];

const first = {
  replies: [{ artifactId: 'video', atMs: 2_000, url: 'https://example.org/video' }],
  nextBefore: 51,
};

it('keeps all loaded pages and the exact cursor for retry, then appends the earlier page once', () => {
  const earlier = { artifactId: 'earlier', atMs: 1_000, url: 'https://example.org/earlier' };
  const loaded = applyReplyPage(first, { replies: [earlier], nextBefore: 12 }, first.nextBefore);
  const failed = applyReplyPage(loaded, 'retry', 12);
  expect(failed).toEqual({
    replies: [...first.replies, earlier],
    nextBefore: 12,
    retryEarlier: true,
  });
  expect(threadEntries([], drafts, failed, 5_000)).toEqual(
    threadEntries([], drafts, loaded, 5_000),
  );
  const last = { replies: [{ artifactId: 'last', atMs: 0, url: 'https://example.org/last' }] };
  const complete = applyReplyPage(failed, last, failed?.nextBefore);
  expect(complete).toEqual({ replies: [...first.replies, earlier, ...last.replies] });
  expect(applyReplyPage(complete, last, 12)).toBe(complete);
});

it('clears shared links on denial or disablement and starts fresh on refresh', () => {
  const failed = applyReplyPage(first, 'retry', first.nextBefore);
  expect(applyReplyPage(failed, null, first.nextBefore)).toBeNull();
  expect(applyReplyPage(failed, { replies: [] })).toEqual({ replies: [] });
  expect(applyReplyPage(failed, 'retry')).toBeNull();
  expect(applyReplyPage(null, 'retry')).toBeNull();
});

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
