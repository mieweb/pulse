import type { playerReplies } from '@/db/drafts';
import type { VideoReplyPage, VideoReplyResult } from '@/features/upload/core/video-replies';
import type { ExampleBeat } from './example-beats';

type Entry = ExampleBeat &
  ({ beat: number } | { draftId: string } | { artifactId: string; sharedIndex: number });

export type SharedThread = VideoReplyPage & { retryEarlier?: boolean };

export function applyReplyPage(
  previous: SharedThread | null,
  page: VideoReplyResult,
  before?: number,
): SharedThread | null {
  if (page === null) return null;
  if (before === undefined) return page === 'retry' ? null : page;
  if (!previous || previous.nextBefore !== before) return previous;
  if (page === 'retry') return { ...previous, retryEarlier: true };
  return { ...page, replies: [...previous.replies, ...page.replies] };
}

/** A published copy replaces its local row only while that copy is available to play.
 * Keep view credentials out of list data and keys. The player looks them up on tap. */
export function threadEntries(
  beats: ExampleBeat[],
  drafts: ReturnType<typeof playerReplies>,
  shared: VideoReplyPage | null,
  durationMs: number,
): Entry[] {
  const entries: Entry[] = beats.map((beat, index) => ({ ...beat, beat: index }));
  const seen = new Set<string>();
  shared?.replies.forEach(({ artifactId, atMs }, sharedIndex) => {
    if (seen.has(artifactId)) return;
    seen.add(artifactId);
    entries.push({
      artifactId,
      sharedIndex,
      title: 'Shared reply ' + seen.size.toLocaleString(),
      // The publisher supplies the anchor. Display the same bounded time the player seeks.
      startMs: Math.min(atMs, durationMs),
    });
  });
  for (const draft of drafts) {
    if (draft.publishedArtifactId && seen.has(draft.publishedArtifactId)) continue;
    entries.push({ draftId: draft.id, title: draft.name || 'Untitled reply', startMs: draft.atMs });
  }
  return entries.sort((a, b) => a.startMs - b.startMs);
}
