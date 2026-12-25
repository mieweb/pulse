import { thumbnail } from '@mieweb/pulse-editor';

import { createDraft, deleteDraft, segmentsForDraft } from '@/db/drafts';
import { addMediaClips } from '@/features/recorder/add-media-clips';
import { deleteQuietly } from '@/utils/file-store';
import { formatDuration } from '@/utils/format';
import { replySource } from './reply-source';

/** Import the paused picture as a normal, narratable still. Never save the playback token. */
export async function createFrameReply(
  uri: string,
  atMs: number,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) return null;
  let jpeg: string | undefined;
  let created: string | undefined;
  try {
    atMs = Math.round(atMs);
    if (!Number.isSafeInteger(atMs) || atMs < 0) throw new Error('Invalid playhead.');
    const frame = await thumbnail(uri, {
      timeMs: atMs,
      maxWidth: 1920,
      maxHeight: 1920,
      quality: 0.95,
    });
    jpeg = frame.uri;
    if (signal.aborted) return null;
    const result = await addMediaClips(
      [{ uri: jpeg, type: 'image' }],
      async () => {
        created = await createDraft({
          name: `Reply at ${formatDuration(atMs, { floor: true })}`,
          replyTo: { source: replySource(uri), atMs },
        });
        return created;
      },
      { signal },
    );
    // Once committed, the reply belongs to the library even if the viewer just closed.
    if (result.added.length) return result.draftId;
  } catch {
    // Native errors can include the full URL, including its read token.
  } finally {
    if (jpeg) deleteQuietly(jpeg);
  }
  if (created) {
    try {
      if (!(await segmentsForDraft(created)).length) await deleteDraft(created);
    } catch {
      // Leave the draft in place if we can't establish that it's empty.
    }
  }
  if (signal.aborted) return null;
  throw new Error('Couldn’t create a reply from this frame.');
}
