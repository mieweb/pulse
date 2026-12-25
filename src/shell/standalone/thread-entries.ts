import type { watchReplies } from '@/db/drafts';
import type { VideoReplyPage } from '@/features/upload/core/video-replies';
import type { ExampleBeat } from './example-beats';

type Entry = ExampleBeat &
  ({ beat: number } | { draftId: string } | { artifactId: string; sharedIndex: number });

/** A published copy replaces its local row only while that copy is available to play.
 * Keep view credentials out of list data and keys. The player looks them up on tap. */
export function threadEntries(
  beats: ExampleBeat[],
  drafts: ReturnType<typeof watchReplies>,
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
