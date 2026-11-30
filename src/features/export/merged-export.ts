import {
  currentExportDuration,
  exportSignature,
  type ExportAudio,
} from '@/core/media/merge-signature';
import { getDraftUploadStatus, getMergedExport, setMergedExport } from '@/db/drafts';
import { readPictureLayout } from '@/core/media/voiceover-layout';
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import type { VoiceoverMix } from '@/core/media/voiceover';
import type { Segment } from '@/db/schema';
import { getVoiceover } from '@/db/voiceovers';
import type { MergedOutput } from '@/features/upload/core/types';
import { absolutize, exportFileExists, exportRelPath, persistExportFile } from '@/utils/file-store';

async function placedMix(draftId: string, segments: Segment[]): Promise<VoiceoverMix> {
  const mix = await getVoiceover(draftId);
  return {
    ...mix,
    takes: placeVoiceoverTakes(
      mix.takes,
      segments,
      readPictureLayout(segments, mix.voiceoverLayout),
    ),
  };
}

/**
 * The draft's persisted export, if it is a valid export of exactly `segments` (file on disk AND
 * stored signature matches) — else `null`, meaning a merge is needed.
 */
export async function loadMergedExport(
  draftId: string,
  segments: Segment[],
  audio: ExportAudio,
  voiceover?: VoiceoverMix,
): Promise<MergedOutput | null> {
  const mix = voiceover ?? (await placedMix(draftId, segments));
  const record = await getMergedExport(draftId);
  if (!record) return null;
  const durationMs = currentExportDuration(
    { fileExists: exportFileExists(draftId), ...record },
    segments,
    audio,
    mix,
  );
  return durationMs == null ? null : { path: absolutize(exportRelPath(draftId)), durationMs };
}

// Persists run one at a time: each is clear-row → replace file → write-row, and two interleaved
// persists could otherwise leave one merge's file under the other's signature.
let persistQueue: Promise<unknown> = Promise.resolve();

/**
 * The draft's merged video for `segments`: the persisted export when it still matches, else a
 * fresh `mergeClips()` made the persisted export for next time. Every merge is persisted; a
 * `MERGE_VERSION` bump forces a fresh merge after an app update.
 *
 * Persisted even if the caller has moved on (unmounted / clips changed) — the stored signature is
 * of the clips that were merged, so a stale one just won't match on the next read.
 */
export async function resolveMergedExport(
  draftId: string,
  segments: Segment[],
  audio: ExportAudio,
  mergeClips: (voiceover: VoiceoverMix) => Promise<MergedOutput>,
): Promise<MergedOutput> {
  // Snapshot audio once: the cache key and native merge must describe the same takes and mutes.
  const mix = await placedMix(draftId, segments);
  const persisted = await loadMergedExport(draftId, segments, audio, mix);
  if (persisted) return persisted;
  const signature = exportSignature(segments, audio, mix);
  const merged = await mergeClips(mix);
  return {
    path: await persistMergedExport(draftId, signature, merged),
    durationMs: merged.durationMs,
  };
}

/**
 * Make a finished merge the draft's persisted export: clear the row, move the output into
 * `export.mp4`, then record its signature (file first, row second — a crash in between reads as a
 * mismatch and costs one re-merge). Resolves to the path to use from here on: the persisted
 * file, or the untouched cache output when persisting was skipped (the draft is uploading — the
 * run is reading `export.mp4`, so it is never overwritten) or failed.
 */
function persistMergedExport(
  draftId: string,
  signature: string,
  output: MergedOutput,
): Promise<string> {
  const run = persistQueue.then(async () => {
    if ((await getDraftUploadStatus(draftId)) === 'uploading') return output.path;
    let persisted: string | null = null;
    try {
      await setMergedExport(draftId, null);
      persisted = await persistExportFile(draftId, output.path);
      await setMergedExport(draftId, { signature, durationMs: output.durationMs });
      return persisted;
    } catch (e) {
      // Draft deleted mid-merge, disk full, … — whichever file exists still plays (the move
      // consumes the cache output); with no signature recorded the next visit merges again.
      console.warn('[export] could not persist the merged export', e);
      return persisted ?? output.path;
    }
  });
  persistQueue = run.catch(() => {});
  return run;
}
