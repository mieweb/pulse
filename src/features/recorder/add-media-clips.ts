import { imageClip } from '@mieweb/pulse-editor';
import { randomUUID } from 'expo-crypto';

import { type ClipAnchor, END } from '@/core/clip-anchor';
import { describeError, formatSeconds } from '@/features/upload/core/upload-log';
import { deleteQuietly } from '@/utils/file-store';
import { isOutOfSpace } from '@/utils/import-copy';
import { STILL_FALLBACK_MS } from '@/utils/segment-window';
import { recorderEncodeFormat } from '@/utils/import-normalization';

import { prepareVideoClip, storeClip } from './add-external-clip';
import { importLog } from './import-log';
import { getRecorderFormat } from './recorder-format';

export type PickedMedia = { uri: string; type: 'image' | 'video' | 'unknown' };
export type MediaBatchStep = { index: number; total: number; fraction: number };

export type MediaClipsResult = {
  draftId: string | null;
  added: string[];
  skipped: { index: number; why: string }[];
  cancelled: boolean;
};

/**
 * Add one clip per selection, in picker order. Read the anchor as the first clip commits and use
 * that boundary for the whole selection, including after an exact-playhead split. A lazy draft is
 * requested once the first conversion succeeds. The caller owns the picker's files.
 *
 * Unreadable items are skipped. Cancellation or a storage failure stops the batch and leaves
 * completed clips in place. Register each ID with the caller's Undo batch before writing its row.
 */
export async function addMediaClips(
  items: readonly (PickedMedia | { uri: string; type: 'captured-still' })[],
  draftId: string | (() => Promise<string>),
  {
    signal,
    anchor,
    onProgress,
    onWriting,
    onAdded,
    onItemFinished,
  }: {
    signal: AbortSignal;
    anchor?: () => ClipAnchor;
    onProgress?: (step: MediaBatchStep) => void;
    onWriting?: (segmentId: string) => void;
    onAdded?: (segmentId: string) => void;
    /** This picker file has been stored or skipped and can be released before the next item. */
    onItemFinished?: (index: number) => void;
  },
): Promise<MediaClipsResult> {
  const result: MediaClipsResult = { draftId: null, added: [], skipped: [], cancelled: false };
  const total = items.length;
  const target = await getRecorderFormat();
  const imageOptions = {
    ...recorderEncodeFormat(target),
    durationMs: STILL_FALLBACK_MS,
    background: '#000000',
  };
  let fixed: ClipAnchor | null = null;
  const at = () => (fixed ??= anchor?.() ?? END);
  const started = Date.now();
  // Whole percents of the batch are plenty for the ring (native reports far more often).
  let shown = -1;
  for (let index = 0; index < total; index++) {
    if (signal.aborted) break;
    const progress = (fraction: number) => {
      const overall = (index + fraction) / total;
      if (signal.aborted || (fraction > 0 && fraction < 1 && overall - shown < 0.01)) return;
      shown = overall;
      onProgress?.({ index, total, fraction });
    };
    progress(0);
    const item = items[index];
    let prepared: string | null;
    try {
      if (item.type === 'video') {
        prepared = await prepareVideoClip(item.uri, target, signal, progress);
      } else if (item.type === 'image' || item.type === 'captured-still') {
        prepared = (await imageClip(item.uri, imageOptions, { signal, onProgress: progress })).uri;
      } else {
        throw new Error('Unsupported media type');
      }
    } catch (e) {
      if (signal.aborted) break;
      const why = describeError(e);
      if (isOutOfSpace(why)) throw e;
      importLog.warn(`item ${index + 1} of ${total} skipped: ${why}`);
      result.skipped.push({ index, why });
      onItemFinished?.(index);
      continue;
    }
    if (result.draftId === null && !signal.aborted) {
      try {
        result.draftId = typeof draftId === 'string' ? draftId : await draftId();
      } catch (e) {
        if (prepared) deleteQuietly(prepared);
        throw e;
      }
    }
    if (result.draftId === null || signal.aborted) {
      if (prepared) deleteQuietly(prepared);
      break;
    }
    const segmentId = randomUUID();
    const stored = await storeClip(prepared ?? item.uri, {
      draftId: result.draftId,
      segmentId,
      owned: prepared !== null,
      stillUri: item.type === 'captured-still' ? item.uri : undefined,
      signal,
      anchor: () => {
        onWriting?.(segmentId);
        return at();
      },
    });
    if (!stored) break;
    result.added.push(segmentId);
    onAdded?.(segmentId);
    onItemFinished?.(index);
  }
  result.cancelled = signal.aborted && result.added.length + result.skipped.length < total;
  importLog.info(
    `media: ${result.added.length} of ${total} added in ${formatSeconds(Date.now() - started)}` +
      (result.skipped.length ? `, ${result.skipped.length} skipped` : '') +
      (result.cancelled ? ', cancelled' : ''),
  );
  return result;
}
